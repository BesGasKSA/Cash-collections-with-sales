/**
 * Who did what on a business day (2027-01-02): every save, correction, approval and receipt, by role.
 * Run: node tests/day-timeline.js
 */
var c = require('./stub-harness').buildContext(), S = c.SHEETS, T = c.todayRiyadh_(), D = function (n) { return c.costDateAdd_(T, n); };
var pass = 0, fail = 0;
function check(ok, label, got) { if (ok) pass++; else { fail++; console.log('FAIL: ' + label + (got === undefined ? '' : ' -> ' + JSON.stringify(got).slice(0, 500))); } }
function w(s, o) { if (o.txNo) { var n = o.txNo; delete o.txNo; c.writeRow(S[s], o); o.txNo = n; } c.writeRow(S[s], o); }
var d = D(-1), at = function (h) { return d + 'T' + h + ':00.000Z'; };
['adm:admin', 'dep:deputy_operations_manager', 'am1:cluster_manager', 'am2:cluster_manager', 'bmA:store_manager', 'col:collector', 'd1:driver'].forEach(function (x) { var p = x.split(':'); w('USERS', { id: p[0], name: 'N-' + p[0], role: p[1], email: p[0] + '@example.test', active: true }); });
w('CLUSTERS', { id: 'K1', name: 'A1', clusterManagerUserId: 'am1' }); w('CLUSTERS', { id: 'K2', name: 'A2', clusterManagerUserId: 'am2' });
[['A', 'K1'], ['B', 'K2']].forEach(function (x) { w('LOCATIONS', { id: x[0], name: 'Br' + x[0], city: 'C' + x[0], clusterId: x[1], collectorUserId: 'col', active: true, createdAt: '2026-01-01T00:00:00Z' }); });
w('STORES', { id: 'sA', name: 'SA', locationId: 'A', storeManagerUserId: 'bmA', active: true }); w('STORES', { id: 'sB', name: 'SB', locationId: 'B', storeManagerUserId: 'adm', active: true });
w('CARS', { id: 'c1', code: 'CR-1', label: 'c1', locationId: 'A', driverUserId: 'd1', active: true, createdAt: '2026-01-01T00:00:00Z' });
w('CARS', { id: 'c2', code: 'CR-2', label: 'c2', locationId: 'B', driverUserId: 'd1', active: true, createdAt: '2026-01-01T00:00:00Z', trail: [{ from: '', locationId: 'A' }, { from: T, locationId: 'B', by: 'adm', at: at('11:00'), reason: 'need' }] });
function e(id, loc, t, src, o) { w('ENTRIES', Object.assign({ id: id, date: d, locationId: loc, sourceType: t, sourceId: src, cashSales: 100, posSales: 0, productId: 'p', qty: 1, unitPrice: 100, branchDay: true }, o)); }
e('e1', 'A', 'store', 'sA', { submissionId: 's1', txNo: 'DAY-1', enteredBy: 'am1', createdAt: at('12:00'), voided: true, voidedBy: 'am1', voidedAt: at('14:00'), voidReason: 'wrong' });
e('e2', 'A', 'store', 'sA', { submissionId: 's2', txNo: 'DAY-2', enteredBy: 'am1', createdAt: at('15:00'), correctedFrom: 's1', correctionReason: 'fixed price', directDepositAmount: 30, consumedBy: 'h2' });
e('e3', 'A', 'car', 'c1', { submissionId: 's2', txNo: 'DAY-2', enteredBy: 'am1', createdAt: at('15:00'), cashSales: 50, consumedBy: 'h2' });
e('e4', 'B', 'store', 'sB', { submissionId: 's3', txNo: 'DAY-3', enteredBy: 'am2', createdAt: at('16:00') });
e('e5', 'A', 'store', 'sA', { date: D(-3), submissionId: 's0', enteredBy: 'am1', createdAt: at('01:00') });
w('HANDOFFS', { id: 'h1', kind: 'cluster_to_collector', txNo: 'HAC-1', locationId: 'A', clusterId: 'K1', fromUserId: 'am1', toUserId: 'col', amount: 100, status: 'returned', createdAt: at('12:30'), deputyReturnedAt: at('13:00'), deputyReturnedBy: 'dep', returnReason: 'check it', resubmittedAs: 'h2', sourceEntryIds: ['e1'], sourceHandoffIds: [], handoffDate: d });
w('HANDOFFS', { id: 'h2', kind: 'cluster_to_collector', txNo: 'HAC-2', locationId: 'A', clusterId: 'K1', fromUserId: 'am1', toUserId: 'col', amount: 120, status: 'confirmed', resubmitOf: 'h1', revision: 2, createdAt: at('15:10'), deputyValidatedAt: at('15:20'), deputyValidatedBy: 'dep', confirmedAt: at('17:00'), confirmedBy: 'col', sourceEntryIds: ['e2', 'e3'], sourceHandoffIds: [], handoffDate: d, consumedBy: 'dp' });
w('HANDOFFS', { id: 'dp', kind: 'deposit', txNo: 'DEP-1', fromUserId: 'col', amount: 99999, bankReference: 'R', status: 'completed', createdAt: at('18:00'), sourceHandoffIds: ['h2'], sourceEntryIds: [] });
w('INV_MOVES', { id: 'm1', kind: 'purchase', locationId: 'A', qty: 5, date: d, enteredBy: 'bmA', createdAt: at('10:00') }); w('INV_MOVES', { id: 'm2', kind: 'purchase', locationId: 'A', qty: 5, date: d, enteredBy: 'bmA', createdAt: at('10:00') });
w('PURCHASE_DAYS', { id: 'x1', locationId: 'B', date: d, status: 'none', by: 'am2', at: at('09:00'), history: [{ status: 'none', by: 'am2', at: at('09:00') }] });
c.setConfig_ && c.setConfig_('branchDayFrom', D(-20)); c.branchDayFrom_ = function () { return D(-20); };
function tl(id, o) { c.resetExecMemo_(); return c.actionDayTimeline_(Object.assign({ dateFrom: d, dateTo: d }, o || {}), c.getById_(S.USERS, id)); }
function ks(r) { return (r.steps || []).map(function (s) { return s.k + ':' + (s.loc || '') + ':' + (s.by || ''); }); }
var before = JSON.stringify(['ENTRIES', 'HANDOFFS', 'CARS', 'INV_MOVES', 'PURCHASE_DAYS', 'AUDIT'].map(function (s) { return c.readSheet(S[s]); }));
var a = tl('adm'), k = ks(a); console.log(k.join('\n'));
check(a.ok && a.steps.every(function (s, i) { return !i || a.steps[i - 1].at <= s.at; }), 'in the order it happened');
['tl_saved:A:am1', 'tl_cancelled:A:am1', 'tl_resaved:A:am1', 'deputy_returned:A:dep', 'area_resent:A:am1', 'deputy_ok:A:dep', 'tl_bought:A:bmA', 'tl_noBuy:B:am2', 'tl_saved:B:am2'].forEach(function (x) { check(k.filter(function (y) { return y === x; }).length === 1, 'once: ' + x, k); });
check(a.steps.some(function (s) { return s.by === 'col' && s.tx === 'HAC-2'; }), 'the collector receipt is there');
check(a.steps.some(function (s) { return s.k === 'deposited' && s.amount == null; }), 'a deposit carries no figure: it holds other branches too');
check(a.steps.some(function (s) { return s.k === 'tl_moved' && s.car === 'c2' && s.fromLoc === 'A' && s.toLoc === 'B'; }), 'a car moved the next day is explained');
var rs = a.steps.filter(function (s) { return s.k === 'tl_resaved'; })[0]; check(rs.amount === 150 && rs.card === 30 && rs.n === 2 && rs.reason === 'fixed price', 'figures of the corrected day', rs);
check(a.steps.filter(function (s) { return s.k === 'tl_bought'; })[0].n === 2, 'two items bought together are one step');
check(!a.steps.some(function (s) { return s.day === D(-3); }), 'other days stay out');
check(a.missing.length === 1 && a.missing[0].id === 'c2' && a.missing[0].loc === 'A', 'the car that left is still awaited where it was', a.missing);
check(tl('adm', { dateFrom: D(-3) }).missing.length === 0 && ks(tl('adm', { dateFrom: D(-3) })).length === k.length + 1, 'a range lists more days, without the missing list');
check(ks(tl('adm', { locationId: 'B' })).every(function (x) { return /:B:/.test(x); }), 'one branch only'); check(ks(tl('adm', { clusterId: 'K1' })).every(function (x) { return /:A:/.test(x) || /deposited/.test(x); }), 'one area only'); check(ks(tl('adm', { city: 'CB' })).every(function (x) { return /:B:/.test(x); }), 'one city only');
var m1 = ks(tl('am1')); check(m1.length > 5 && !m1.some(function (x) { return /:B:am2/.test(x); }), 'an area manager sees own branches', m1);
check(!ks(tl('am1', { locationId: 'B' })).filter(function (x) { return x.indexOf('tl_moved') < 0; }).length, 'and asking for another gives nothing', ks(tl('am1', { locationId: 'B' })));
check(ks(tl('bmA')).length > 0 && !ks(tl('bmA')).some(function (x) { return /am2/.test(x); }), 'a branch manager sees own branch');
check(ks(tl('d1')).length === 0 && ks(tl('col')).length === 0, 'a driver sees only own entries; a collector has no entries list', [ks(tl('d1')), ks(tl('col'))]);
check(tl('adm', { dateFrom: 'x' }).error === 'invalid_date' && tl('adm', { dateFrom: T, dateTo: d }).error === 'invalid_date' && tl('adm', { dateFrom: D(-40) }).error === 'period_too_long', 'wrong dates are refused');
check(before === JSON.stringify(['ENTRIES', 'HANDOFFS', 'CARS', 'INV_MOVES', 'PURCHASE_DAYS', 'AUDIT'].map(function (s) { return c.readSheet(S[s]); })), 'nothing is written');
// staff names through the assistant: own branches only
function who(id, b) { c.resetExecMemo_(); var r = c.waAiTool_(c.getById_(S.USERS, id), 'who_runs', { place: b, branch: b }, { lang: 'en' }); return r.data || r; }
c.writeRow(S.LOCATIONS, Object.assign({}, c.getById_(S.LOCATIONS, 'A'), { name: 'Nakheel' })); c.writeRow(S.LOCATIONS, Object.assign({}, c.getById_(S.LOCATIONS, 'B'), { name: 'Yasmin' }));
check(who('am1', 'Nakheel').areaManager === 'N-am1' && who('adm', 'Yasmin').areaManager === 'N-am2' && who('col', 'Yasmin').areaManager === 'N-am2', 'who runs: own branch, the admin any, a collector the branches collected', [who('am1', 'Nakheel'), who('adm', 'Yasmin'), who('col', 'Yasmin')]);
check(who('am1', 'Yasmin').areaManager === undefined && !!who('am1', 'Yasmin').error, 'not another area\'s', who('am1', 'Yasmin'));
// a two-step sign-in: one password, one session
var key = []; for (var i = 0; i < 20; i++) key.push(i + 1);
w('USERS', Object.assign({}, c.getById_(S.USERS, 'adm'), { tfaOn: true, tfaSecret: c.tfaSeal_('adm', key) })); c.resetExecMemo_();
var ch = c.tfaChallenge_(c.getById_(S.USERS, 'adm'), false), st = Math.floor(Date.now() / 1000 / c.TFA_STEP_SEC_), code = function (n) { return c.hotp_(key, st + n, c.TFA_DIGITS_); };
var bad = c.actionLoginTwoFactor_({ challenge: ch, code: '000' }), l1 = c.actionLoginTwoFactor_({ challenge: ch, code: code(0) }); c.resetExecMemo_();
check(bad.error === 'twofa_invalid_code' && l1.ok && !!l1.token, 'a wrong code can be tried again', [bad, l1.error]);
check(c.actionLoginTwoFactor_({ challenge: ch, code: code(1) }).error === 'twofa_expired', 'the same challenge does not open a second session');
check(c.actionLoginTwoFactor_({ challenge: c.tfaChallenge_(c.getById_(S.USERS, 'adm'), false), code: code(1) }).ok === true, 'a new sign-in does');
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
