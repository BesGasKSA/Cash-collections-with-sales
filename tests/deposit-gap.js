// node tests/deposit-gap.js : a receipt within 5 SAR is accepted and above it is not, the 3 pm mail, and the
// deposits pivot of the page (APP_CLIENT: its index.html). Made-up data only.
var harness = require('./stub-harness.js'), fs = require('fs'), path = require('path'), vm = require('vm'), pass = 0, fail = 0;
function check(c, m) { if (c) { pass++; console.log('PASS: ' + m); } else { fail++; console.log('FAIL: ' + m); } }
function eq(a, b, m) { check(JSON.stringify(a) === JSON.stringify(b), m + (JSON.stringify(a) === JSON.stringify(b) ? '' : ' got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b))); }
function world() {
  var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_(), w = { c: c, S: S, t: {}, mails: [] };
  w.call = function (p) { c.resetExecMemo_(); try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
  [['fin', 'finance'], ['acc', 'accountant'], ['col', 'collector'], ['col2', 'collector'], ['am', 'cluster_manager'], ['ops', 'operations_manager'], ['off', 'operations_manager']].forEach(function (u) {
    c.writeRow(S.USERS, { id: u[0], name: 'name ' + u[0], email: u[0] + '@example.test', role: u[1], active: u[0] !== 'off', language: u[0] === 'col2' ? 'ur' : 'en', languageChosen: true, salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); });
  c.writeRow(S.CITIES, { id: 'CT', name: 'X', accountantUserId: 'acc' });
  c.writeRow(S.CLUSTERS, { id: 'A1', name: 'A1', clusterManagerUserId: 'am' });
  c.writeRow(S.LOCATIONS, { id: 'L1', name: 'Branch <one>', city: 'X', clusterId: 'A1', collectorUserId: 'col', active: true });
  c.PropertiesService.getScriptProperties().setProperty(c.TX_FLAG_, '1'); c.resetExecMemo_();
  ['fin', 'acc', 'col', 'col2'].forEach(function (u) { w.t[u] = w.call({ action: 'login', email: u + '@example.test', password: 'Bootstrap#1' }).token; });
  w.hold = function (id, to, amt, hours) { var at = new Date(Date.now() - hours * 3600000).toISOString(); c.writeRow(S.HANDOFFS, { id: id, kind: 'cluster_to_collector', status: 'confirmed', fromUserId: 'am', toUserId: to, locationId: 'L1', clusterId: 'A1', amount: amt, breakdown: { netCashOwed: amt }, createdAt: at, confirmedAt: at, sourceEntryIds: [], sourceHandoffIds: [] }); c.resetExecMemo_(); };
  w.photo = function () { return w.call({ action: 'uploadEntryPhoto', token: w.t.col, fileBase64: Buffer.from('x').toString('base64'), fileName: 'a.jpg', fileMime: 'image/jpeg' }).fileId; };
  w.dep = function (amt, rc, x) { return w.call(Object.assign({ action: 'recordDeposit', token: w.t.col, bankReference: '12345678', depositAmount: amt, attachmentId: w.photo(), receiptCheck: rc }, x || {})); };
  w.rows = function () { c.resetExecMemo_(); return c.readSheet(S.HANDOFFS).filter(function (h) { return h.kind === 'deposit'; }); };
  c.sendMail_ = function (to, sub, text, html) { w.mails.push({ to: String(to), sub: sub, text: text, html: html }); return 'test'; };
  return w;
}
function rc(read, x) { return Object.assign({ status: 'match', readAmount: read, amountOk: true, referenceOk: true, dateOk: true, readDate: '2027-01-01' }, x || {}); }

console.log('--- within 5 SAR, up or down ---');
[[1000, 'match'], [1005, 'match'], [995, 'match'], [1000.01, 'match']].forEach(function (k) {
  var w = world(); w.hold('h1', 'col', 1000, 5); var r = w.dep(1000, rc(k[0], { status: 'mismatch', amountOk: false }));
  check(r.ok, k[0] + ' read for 1000: accepted ' + (r.error || '')); eq(r.handoff && r.handoff.receiptCheck.status, k[1], 'and judged by the server, not by the phone'); check(!r.handoff.receiptFlag, 'with no flag'); eq(r.handoff.amount, 1000, 'the deposit stays what was typed');
});
console.log('--- more than 5 ---');
[1005.01, 994.99, 1500, 47485].forEach(function (k) {
  var w = world(); w.hold('h1', 'col', 1000, 5); var r = w.dep(1000, rc(k));   // the phone claims it matches
  eq(r.error, 'receipt_amount', k + ' read for 1000: refused'); eq(r.gap, Math.round((k - 1000) * 100) / 100, 'the difference is said'); eq(w.rows().length, 0, 'nothing is written');
  eq(w.c.getById_(w.S.HANDOFFS, 'h1').consumedBy || null, null, 'the cash is still his');
});
(function () {
  var w = world(); w.hold('h1', 'col', 1000, 5);
  var r = w.dep(1000, rc(1003, { dateOk: false, readDate: '2026-12-01' })); check(r.ok && r.handoff.receiptFlag, 'within 5 but another date: recorded and flagged for the accountant');
  w = world(); w.hold('h1', 'col', 1000, 5); r = w.dep(1000, rc(1003, { referenceOk: false })); check(r.ok && !r.handoff.receiptFlag, 'within 5, same date, reference not read: accepted');
  w = world(); w.hold('h1', 'col', 1000, 5); r = w.dep(1000, rc(1003, { referenceOk: false, dateOk: null })); check(r.ok && r.handoff.receiptFlag, 'neither reference nor date: flagged');
  w = world(); w.hold('h1', 'col', 1000, 5); r = w.dep(1000, rc(1003, { dateOk: null })); check(r.ok && r.handoff.receiptFlag, 'within 5 but the date was not read: flagged');
  w = world(); w.hold('h1', 'col', 1000, 5); r = w.dep(1000, rc(1000, { dateOk: null })); check(r.ok && !r.handoff.receiptFlag, 'the exact amount, date not read: accepted');
  w = world(); w.hold('h1', 'col', 1000, 5); w.dep(1000, rc(1500)); w.c.resetExecMemo_(); check(w.c.readSheet(w.S.AUDIT).some(function (a) { return a.action === 'deposit_refused_receipt' && /1500/.test(a.detail); }), 'a refusal is on the audit trail');
  w = world(); w.hold('h1', 'col', 1000, 5); r = w.dep(1000, { status: 'unread', readAmount: null }); check(r.ok && r.handoff.receiptFlag, 'not readable: recorded and flagged');
  w = world(); w.hold('h1', 'col', 1000, 5); r = w.dep(1000, null); check(r.ok, 'no reading (a PDF): recorded as before');
  w = world(); w.hold('h1', 'col', 1000, 5); r = w.dep(1000, rc(5000), { dryRun: true }); check(r.ok, 'the preview never refuses'); eq(w.rows().length, 0, 'and writes nothing');
})();
(function () {
  var w = world(); w.hold('h1', 'col', 1000, 5); var r = w.dep(1000, rc(1000, { readTime: '14:32', readBank: 'rajhi' })); eq([r.handoff.receiptCheck.readTime, r.handoff.receiptCheck.readBank], ['14:32', 'rajhi'], 'the time and the bank are kept');
  w.hold('h2', 'col', 500, 1); r = w.dep(500, rc(500, { readTime: '25:99', readBank: '<b>x' })); eq([r.handoff.receiptCheck.readTime, r.handoff.receiptCheck.readBank], [null, null], 'anything else is not');
  var L = w.call({ action: 'listDepositsToConfirm', token: w.t.acc }).deposits; eq(L.map(function (d) { return [d.recordedBy, !!d.createdAt, d.sameRef.length]; }), [['col', true, 1], ['col', true, 1]], 'who recorded it and when, and the same bank reference on two deposits is named');
})();
console.log('--- the accountant ---');
(function () {
  function one(read) { var w = world(); w.hold('h1', 'col', 1000, 5); var r = w.dep(1000, null), d = w.c.getById_(w.S.HANDOFFS, r.handoff.id); d.receiptFlag = true; d.receiptCheck = { status: 'mismatch', readAmount: read, amountOk: false }; w.c.writeRow(w.S.HANDOFFS, d); w.id = d.id; return w; }
  var w = one(1500), go = function (u, x) { return w.call(Object.assign({ action: 'confirmDeposit', token: w.t[u], id: w.id, decision: 'confirm' }, x || {})); };
  eq(go('acc').error, 'receipt_gap', 'cannot confirm a deposit 500 away from its receipt'); eq(go('acc', { note: 'fine' }).error, 'receipt_gap', 'not with a note either');
  check(go('acc', { decision: 'reject', note: 'wrong amount' }).ok, 'may reject it with a reason');
  w = one(1005); check(go('acc').ok, '5 away is confirmed');
  w = one(1500); eq(w.c.getById_(w.S.HANDOFFS, w.id).acct.ids, ['acc'], 'the city has its own accountant'); eq(w.call({ action: 'listDepositsToConfirm', token: w.t.fin }).deposits.length, 1, 'finance sees it all the same');
  eq(go('fin').error, 'note_required', 'finance needs to write why'); check(go('fin', { note: 'bank paper seen' }).ok, 'and then may');
})();
console.log('--- 3 pm ---');
(function () {
  var w = world(), c = w.c, now = Date.now(); eq(c.collectorsHoldDaily_().sent, 0, 'nobody holds anything: no mail');
  w = world(); c = w.c; w.hold('h1', 'col', 1000, 75.5); w.hold('h2', 'col', 250.5, 3); w.hold('h3', 'col2', 90, 0.2);
  c.writeRow(w.S.HANDOFFS, Object.assign({}, c.getById_(w.S.HANDOFFS, 'h3'), { id: 'h4', txNo: null, status: 'pending', amount: 5555 })); c.resetExecMemo_(); w.mails.length = 0;
  var L = c.collectorsHolding_(now); eq(L.map(function (x) { return [x.userId, x.due, x.hours, x.count]; }), [['col', 1250.5, 75, 2], ['col2', 90, 0, 1]], 'who, how much, how long: the oldest first, and a request not received yet is not his');
  var r = c.collectorsHoldDaily_(); eq([r.sent, r.holding], [4, 2], 'two collectors, finance and operations; nobody who is switched off');
  var by = {}; w.mails.forEach(function (m) { by[m.to.split('@')[0]] = m; }); eq(Object.keys(by).sort(), ['col', 'col2', 'fin', 'ops'], 'the right people');
  check(/1,250\.50/.test(by.col.sub) && /3 d 3 h/.test(by.col.sub), 'his own mail says the sum and the time: ' + by.col.sub); check(!/name col2/.test(by.col.html + by.col.text), 'and never another collector');
  check(by.col.html.indexOf('<one>') < 0 && by.col.html.indexOf('&lt;one&gt;') > 0, 'names are escaped'); check(/name col/.test(by.fin.html) && /name col2/.test(by.fin.html) && /1,340\.50/.test(by.fin.sub), 'management sees everyone and the total');
  check(/dir="rtl"/.test(by.col2.html) && /گھنٹے/.test(by.col2.sub), 'in his own language'); check(/open=deposit_due/.test(by.col.html) && /open=screen%3Acollections/.test(by.fin.html), 'the buttons open the right screens');
  eq(c.collectorsHoldDaily_().skipped, 'already_sent', 'once a day'); eq(w.mails.length, 4, 'no second mail');
  c.resetExecMemo_(); w.mails.length = 0; check(w.dep(1250.5, rc(1250.5)).ok, 'he banks it all'); w.mails.length = 0; c.resetExecMemo_();
  eq(c.collectorsHolding_(now).map(function (x) { return x.userId; }), ['col2'], 'and is off the list');
})();
var srv = fs.readFileSync(path.join(__dirname, '../server/server.mjs'), 'utf8'); check(/\[15, 0, 'collectorsHold'\]/.test(srv) && /collectorsHold: \(\) => runGs\('collectorsHoldDaily_'/.test(srv), 'the schedule runs it at 15:00 Riyadh');
console.log('--- the pivot and the page ---');
var page = process.env.APP_CLIENT || path.join(__dirname, '../../app-de27-cl/index.html');
if (!fs.existsSync(page)) check(false, 'the page is not there: set APP_CLIENT'); else (function () {
  var html = fs.readFileSync(page, 'utf8').replace(/\r\n/g, '\n'), x = vm.createContext({ state: {}, userName: function (i) { return i; }, t: function (k) { return k; }, fmtDay_: function (d) { return d; }, rdIso_: function (s) { return String(s).slice(0, 10); } });
  function fn(n) { var i = html.indexOf('\nfunction ' + n + '('), e = html.indexOf('\n}\n', i), l = html.indexOf('\n', i + 1); return html.charAt(l - 1) === '}' ? html.slice(i, l) : html.slice(i, e + 2); }
  ['rcDigits_', 'cpDays_', 'dcfItem_', 'dcfKey_', 'dcfTree_', 'rcGap_', 'rcFar_', 'rcRefNorm_', 'rcAddDays_', 'rcTime_', 'rcBank_', 'receiptCheck_'].forEach(function (n) { vm.runInContext(fn(n), x); });
  vm.runInContext(html.slice(html.indexOf('\nvar RC_BANKS_ = ['), html.indexOf('];\n', html.indexOf('\nvar RC_BANKS_ = [')) + 2), x);
  vm.runInContext("var RECEIPT_TOL_ = 5, DCF_ST_ = ['far', 'date', 'near', 'same', 'unread'];", x);
  var seed = 7, rnd = function (n) { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }, ds = [];
  for (var i = 0; i < 400; i++) { var a = 100 + rnd(9999999) / 100, k = rnd(5), rcx = k === 0 ? null : k === 1 ? { status: 'unread', readAmount: null } : { status: 'x', readAmount: Math.round((a + (k === 2 ? 0 : (rnd(2000) - 1000) / 100)) * 100) / 100, dateOk: rnd(4) > 0, referenceOk: rnd(4) > 0 };
    ds.push({ id: 'd' + i, txNo: 'DEP-' + i, fromUserId: 'c' + rnd(6), amount: a, bankDate: '2026-12-' + (10 + rnd(20)), createdAt: '2026-12-30T10:00:00Z', receiptCheck: rcx, acct: { cities: rnd(3) ? ['X'] : ['Y', 'X'] } }); }
  var it = ds.map(function (d) { return x.dcfItem_(d, '2027-01-01'); }), want = ds.reduce(function (s, d) { return s + Math.round(d.amount * 100); }, 0), bad = 0, sums = 0;
  [['collector'], ['city', 'day'], ['receipt', 'collector', 'day'], ['day', 'receipt', 'city', 'collector']].forEach(function (dims) {
    var T = x.dcfTree_(it, dims, x.dcfKey_); if (T.c !== want || T.n !== 400) bad++;
    (function walk(n) { sums++; if (n.read !== n.c - n.unread + n.up - n.dn) bad++; if (!n.kids.length) return; ['n', 'c', 'read', 'up', 'dn', 'unread'].forEach(function (f) { if (n.kids.reduce(function (s, y) { return s + y[f]; }, 0) !== n[f]) bad++; }); n.kids.forEach(walk); })(T);
  });
  eq(bad, 0, sums + ' pivot lines: every level adds up to the cent and receipts = deposited - not read + higher - lower');
  var ty = { amount: 1000, ref: '', day: '2027-01-01', tol: 5 }, P = function (a) { return { amounts: a, refs: [], dates: ['2027-01-01'], text: 'x' }; };
  try { eq([x.receiptCheck_(P([1005]), ty).amountOk, x.receiptCheck_(P([1005.01]), ty).amountOk, x.receiptCheck_(P([995]), ty).amountOk, x.receiptCheck_(P([1004]), Object.assign({}, ty, { tol: 0 })).amountOk], [true, false, true, false], 'the phone uses the same 5 SAR, and only for a bank deposit'); } catch (e) { check(false, 'receiptCheck_: ' + e.message); }
  ['rcTime_', 'rcBank_', 'rcBankName_', 'rcLag_', 'rcDur_', 'rcStamp_'].forEach(function (n) { vm.runInContext(fn(n), x); });
  [['Date 31/12/2026 14:32:10 Amount 500.00', '14:32'], ['31-12-2026 02:05 PM', '14:05'], ['٣١/١٢/٢٠٢٦ ٠٩:٤٥ ص', '09:45'], ['12:15 am 2026-12-31', '00:15'], ['9:41  Transfer done. 2026-12-31 18:07', '18:07'], ['9:41 status 10:22 other', null], ['no clock here 123.45', null], ['Ref 12:99 31/12/2026', null], ['التاريخ 31/12/2026 الوقت 11:20 م', '23:20'], ['Dec 31, 2026 07:03', '07:03'], ['10:22:05 first, 9:41 phone', '10:22'], ['31/12/2026 14:30 31/12/2026 15:30', null]].forEach(function (k) { eq(x.rcTime_(k[0]), k[1], 'time in "' + k[0] + '"'); });
  [['Al Rajhi Bank deposit', 'rajhi'], ['مصرف الراجحي', 'rajhi'], ['البنك الأهلي السعودي', 'snb'], ['SNB AlAhli', 'snb'], ['من بنك الرياض الى مصرف الإنماء', 'riyad+inma'], ['BANK ALBILAD', 'bilad'], ['Riyadh branch, cash', null], ['', null], ['Sabb ATM', 'sab'], ['The Saudi Awwal Bank', 'sab'], ['Banque Saudi Fransi', 'fransi'], ['disabled sabotage', null]].forEach(function (k) { eq(x.rcBank_(k[0]), k[1], 'bank in "' + k[0] + '"'); });
  eq(x.rcLag_({ createdAt: '2026-12-31T16:02:00Z', receiptCheck: { readDate: '2026-12-31', readTime: '14:32', dateOk: true } }), 270, 'recorded 4 h 30 min after, in Riyadh time'); eq(x.rcLag_({ createdAt: 'x', receiptCheck: { readDate: '2026-12-31' } }), null, 'no time, no delay'); eq(x.rcStamp_('2026-12-31T22:30:00Z'), '2027-01-01 01:30', 'shown in Riyadh time on any device');
  var n = 0; html.replace(/<script(?![^>]*src=)[^>]*>([\s\S]*?)\n<\/script>/g, function (m, b) { new vm.Script(b); n++; }); check(n > 0, 'the page parses');
})();
console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
