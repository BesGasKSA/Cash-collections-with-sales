/**
 * The branch day's sum, three ways: the page's own code, the server, and plain counting in halalas.
 * Hundreds of made-up days, every kind of line. Run: node tests/branch-day-sums.js [part 1-5] [days]
 * (the parts are different days and can run at the same time; DE27_CLIENT names another index.html)
 */
var fs = require('fs'), vm = require('vm'), path = require('path'), harness = require('./stub-harness'), pass = 0, fail = 0;
function check(c, l) { if (c) pass++; else { fail++; if (fail < 25) console.log('FAIL: ' + l); } }
var PART = Number(process.argv[2] || 1), file = process.env.DE27_CLIENT || [path.join(__dirname, '..', 'index.html'), path.join(__dirname, '..', '..', 'app-de27-cl', 'index.html')].filter(function (f) { return fs.existsSync(f) && fs.readFileSync(f, 'utf8').indexOf('function adyParts_(') >= 0; })[0];
if (!file) { console.log('no client with the branch day page found'); process.exit(1); }
var src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
function fn(n) { var i = src.indexOf('\nfunction ' + n + '('); if (i < 0) throw new Error('missing ' + n); i++; var nl = src.indexOf('\n', i), one = src.slice(i, nl); if (/\}\s*$/.test(one)) { try { new vm.Script(one); return one; } catch (e) {} } return src.slice(i, src.indexOf('\n}', i) + 2); }
// ---- a made-up company ----
var seed = 20270101 + PART * 7919; function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; } function int(a, b) { return a + Math.floor(rnd() * (b - a + 1)); } function pick(l) { return l[int(0, l.length - 1)]; }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { c.resetExecMemo_(); try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.stack || e) }; } }
[['adm', 'admin'], ['am', 'cluster_manager'], ['col', 'collector'], ['dep', 'deputy_operations_manager'], ['d1', 'driver'], ['d2', 'driver'], ['d3', 'driver']].forEach(function (u) { c.writeRow(S.USERS, { id: u[0], name: u[0], email: u[0] + '@example.test', role: u[1], active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); });
c.writeRow(S.CLUSTERS, { id: 'A1', name: 'A1', clusterManagerUserId: 'am' }); c.writeRow(S.LOCATIONS, { id: 'L1', name: 'L1', city: 'X', clusterId: 'A1', collectorUserId: 'col', active: true });
c.writeRow(S.STORES, { id: 'ST', name: 'st', locationId: 'L1', storeManagerUserId: 'adm', active: true });
['1', '2', '3'].forEach(function (n) { c.writeRow(S.CARS, { id: 'C' + n, label: 'C' + n, locationId: 'L1', driverUserId: 'd' + n, active: true }); c.writeRow(S.POS, { id: 'P' + n, posId: '100' + n, label: 'p', ownerType: 'car', ownerId: 'C' + n, assignedUserId: 'd' + n, active: true }); });
c.writeRow(S.POS, { id: 'PS', posId: '2000', label: 'p', ownerType: 'store', ownerId: 'ST', assignedUserId: 'adm', active: true });
var PR = { iron: 37, fiber: 37, five: 16.82, cyl: 186, hose: 11, reg: 45.55 };
Object.keys(PR).forEach(function (k) { c.writeRow(S.PRODUCTS, { id: k, name: k, type: 'goods', unitPrice: PR[k], priceLocked: k === 'cyl', active: true }); });
c.writeRow(S.EXPENSE_ITEMS, { id: 'X', name: 'fuel', active: true }); c.writeRow(S.INCOME_ITEMS, { id: 'I', name: 'old debt', active: true });
c.writeRow(S.CUSTOMERS, { id: 'CU', name: 'cust', code: 'CUS-1', active: true, commissions: { iron: 1.35, five: 0.33 }, deliveryFees: { iron: 2.25 } });
c.writeRow(S.CHANNELS, { id: 'SQ', name: 'Souq Gas', active: true, deliveryFees: { iron: 3.45, five: 1.15, hose: 0.55 }, commissions: { iron: 2.3, fiber: 1.11, five: 0.75 } });
c.writeRow(S.CONFIG, Object.assign({}, c.readSheet(S.CONFIG)[0] || { id: 'config' }, { branchDayFrom: '2026-01-01' })); c.PropertiesService.getScriptProperties().setProperty(c.TX_FLAG_, '1'); c.resetExecMemo_();
var T = {}; ['am', 'dep', 'col'].forEach(function (u) { T[u] = call({ action: 'login', email: u + '@example.test', password: 'Bootstrap#1' }).token; });
// ---- the page's own functions, taken from the page ----
var box = { console: console, state: { user: { id: 'am', role: 'cluster_manager' }, meta: call({ action: 'listMeta', token: T.am }) }, ADY_: { d: {}, cols: ['iron', 'fiber', 'five', 'cyl', 'hose'], date: '' }, localStorage: { setItem: function () {} }, t: function (k) { return k; }, esc: String, money: function (v) { return Number(v).toFixed(2); }, sid: 0 };
box.newSubmissionId_ = function () { return 'sub' + (++box.sid); }; box.productName_ = String; box.adyFull_ = function (u) { return u.id; }; box.userName = String;
vm.createContext(box);
['byId', 'vatRateClient_', 'vatRateFor_', 'entryAmt_', 'adyNum_', 'adyR2_', 'adyFill_', 'adyUk_', 'adyD_', 'adyRow_', 'adyRo_', 'adyEdit_', 'adyProduct_', 'adyPrice_', 'adyChannel_', 'adyLines_', 'adySum_', 'adyFilled_', 'adyTrF_', 'adyRows_', 'adyRich_', 'adyParts_', 'adyTotals_', 'adySg_', 'adyStmt_', 'adySavedParts_', 'adySame_', 'adyPosNo_', 'adyMonOf_', 'adyFromRows_'].forEach(function (n) { vm.runInContext(fn(n), box); });
// ---- typing ----
[['16,5', 16.5], ['16,50', 16.5], ['16.5', 16.5], ['1,250', 1250], ['1,250.75', 1250.75], ['1.250,75', 1250.75], ['1,234,567', 1234567], ['١٢٫٥', 12.5], ['١٬٢٥٠', 1250], ['۱۲', 12], ['16،5', 16.5], ['-5', 0], ['', 0], ['abc', 0], ['1.2.3', 0], ['0.05', 0.05], [' 10 ', 10], ['.5', 0.5]].forEach(function (x) { check(box.adyNum_(x[0]) === x[1], 'typed ' + x[0] + ' is ' + box.adyNum_(x[0]) + ', want ' + x[1]); });
// ---- what a bank receipt says ----
vm.runInContext(src.slice(src.indexOf('\nvar RC_MON_ '), src.indexOf('\nfunction receiptParse_(')), box);
vm.runInContext(src.slice(src.indexOf('\nvar RC_BANKS_ = ['), src.indexOf('];\n', src.indexOf('\nvar RC_BANKS_ = [')) + 2), box);
['rcRefNorm_', 'rcAddDays_', 'receiptParse_', 'rcTime_', 'rcBank_', 'receiptCheck_', 'adySlipSays_', 'adyTrChk_'].forEach(function (n) { vm.runInContext(fn(n), box); });
[['Date: 2026-12-27\nAmount: 80.00 SAR\nReference No: TR99887766', 80, 90, false], ['Amount: 1,250.00 SAR\nFees: 0.58\nReference No: FT2636112345', 1250, 1250, true], ['Amount: 1,250.00 SAR\nFees: 0.58', 1250, 0.58, false],
  ['المبلغ: ١٬٢٥٠٫٠٠ ريال\nالتاريخ 27/12/2026', 1250, 1250, true], ['Transfer amount 500\nTotal with fee 500.58', 500, 500, true], ['SAR 75.50\n27/12/2026', null, 75.5, true], ['Amount 90.00\nRef 80001234', 90, 80, false],
  // the label above its figure, as bank apps print it; a figure without a label confirms, but never accuses
  ['Transfer amount\n1,250.00 SAR\nFees\n0.58', 1250, 1250, true], ['Transfer amount\n1,250.00 SAR', 1250, 125, false], ['المبلغ\nرسوم ٠٫٥٨\n1,250.00', 1250, 0.58, false], ['SAR 1,250.00\nBalance 40,000.00', null, 90, null], ['SAR 1,250.00', null, 12.5, null], ['Branch 27 slip 8084', null, 27, null], ['cash 33188\n8084', null, 33187.5, null]].forEach(function (x) {
  var g = box.adySlipSays_(x[0]), k = box.adyTrChk_(x[0], x[2], '', '2026-12-27'); check(g.a === x[1], 'the receipt says ' + g.a + ', want ' + x[1]); check(k.amountOk === x[3], 'typed ' + x[2] + ' against ' + x[1] + ': ' + k.amountOk); if (x[3] === false) check(k.readAmount === x[1] && k.status === 'mismatch', 'and names the receipt figure ' + k.readAmount); if (x[3] === null) check(k.status === 'unread' && k.readAmount === null, 'and claims nothing: ' + k.status + ' ' + k.readAmount);
});
// ---- a PDF that holds Arabic one letter at a time, from left to right ----
vm.runInContext(fn('pdfLines_'), box);
(function () {
  function line(y, parts) { var x = 300, o = []; parts.forEach(function (p) { o.push({ str: p, width: 5 * p.length, transform: [10, 0, 0, 10, x, y] }); x += 5 * p.length; }); return o; }
  var rev = function (w) { return Array.from(w).reverse(); }, l = box.pdfLines_(line(500, ['ريال', ' ', '340.50', ' ', ':'].concat(rev('المبلغ'))).concat(line(480, ['TR5566', ' ', ':'].concat(rev('العملية'), [' '], rev('رقم')))).concat(line(460, ['Amount', ' ', '12.00', ' ', 'SAR'])).concat(line(440, ['1', ',', '2', '5', '0', '.', '0', '0', ' '].concat(rev('المبلغ')))));
  check(l[0] === 'المبلغ: 340.50 ريال' && l[1] === 'رقم العملية: TR5566' && l[2] === 'Amount 12.00 SAR' && l[3] === 'المبلغ 1,250.00', 'PDF lines in reading order: ' + JSON.stringify(l));
  check(box.adySlipSays_(l[0]).a === 340.5 && box.adySlipSays_(l[3]).a === 1250, 'and the amount beside its label is read');
})();
// ---- days ----
function h(v) { return Math.round(v * 100 + 1e-7); } // halalas
function day(i) { return new Date(Date.UTC(2026, 0, 2 + i)).toISOString().slice(0, 10); }
var N = Number(process.argv[3] || 60), open = [], openNet = 0, sent = 0;
for (var i = 0; i < N; i++) {
  var date = day(i), up = function () { return call({ action: 'uploadEntryPhoto', token: T.am, fileBase64: 'eA==', fileName: 'a.jpg', fileMime: 'image/jpeg' }).fileId; };
  box.ADY_.date = date;
  var load = function () { var r = call({ action: 'branchDayStatus', token: T.am, date: date, activeAreaId: '' }); return JSON.parse(JSON.stringify(r.branches[0])); };
  var b = load(); box.ADY_.data = { branches: [b] }; box.ADY_.d = {};
  var d = box.adyD_(b), w = { sales: 0, add: 0, ded: 0, units: 0 }; b.usual = {};
  if (rnd() < 0.3) d.prices.five = pick(['16.5', '17', '16,9']);
  var price = function (p) { return p !== 'cyl' && d.prices[p] ? Number(d.prices[p].replace(',', '.')) : PR[p]; };
  b.units.forEach(function (u) {
    var r = box.adyRow_(d, u); if (rnd() < 0.12) { r.nil = true; return; }
    if (rnd() < 0.3) r.com = pick(['0', '1.5', '2,25', '0.33']);
    var lines = [], com = r.com === '' ? null : Number(r.com.replace(',', '.'));
    box.ADY_.cols.forEach(function (p, ix) { if (ix > 0 && rnd() < 0.55) return; var q = pick([1, 2, 3, 7, 10, 33, 120, 1250]), sq = rnd() < 0.3 ? int(1, q) : 0; r.q[p] = q === 1250 ? '1,250' : String(q); if (sq) r.sq[p] = String(sq); lines.push([p, q, price(p), sq]); });
    if (rnd() < 0.3) { var xq = int(1, 9), xs = rnd() < 0.4 ? 1 : 0; r.x.push({ p: 'reg', q: xq, u: 45.55, s: xs }); lines.push(['reg', xq, 45.55, xs]); }
    var fee = { iron: 3.45, five: 1.15, hose: 0.55 }, cm = { iron: 2.3, fiber: 1.11, five: 0.75 }, sold = 0;
    lines.forEach(function (l) { sold += h(l[1] * l[2]); w.units += l[1]; if (l[3]) { w.add += h(l[3] * (fee[l[0]] || 0)); w.ded += h(l[3] * (com == null ? cm[l[0]] || 0 : com)); } });
    w.sales += sold;
    if (rnd() < 0.5) { var a = int(1, Math.max(1, Math.floor(sold / 2))); r.dep.push({ pos: u.type === 'store' ? 'PS' : 'P' + u.id.slice(1), a: a / 100, ref: '', ph: '' }); w.ded += a; if (!d.bph) d.bph = up(); }
  });
  var some = w.sales > 0, amt = function () { return int(1, 9999) / 100; }, m;
  if (some && rnd() < 0.4) { m = amt(); d.mon.push({ k: 'other', a: m, item: 'I', why: 'x' }); w.add += h(m); }
  if (some && rnd() < 0.4) { m = amt(); d.mon.push({ k: 'expense', a: m, item: 'X', why: 'x' }); w.ded += h(m); }
  if (some && rnd() < 0.3) { m = amt() / 10; m = Math.round(m * 100) / 100 || 1; d.mon.push({ k: 'discount', a: m, item: 'promotion', why: '' }); w.ded += h(m); }
  if (some && rnd() < 0.3) { m = amt(); d.mon.push({ k: 'transfer', a: m, why: 'x', photo: up() }); w.ded += h(m); }
  if (some && rnd() < 0.3) { m = amt(); d.mon.push({ k: 'channel', a: m, item: 'SQ', why: 'x', photo: up() }); w.ded += h(m); }
  var iron = b.units.reduce(function (z, u) { var r = d.rows[box.adyUk_(u)]; return z + (r && !r.nil ? box.adyNum_(r.q.iron) : 0); }, 0);
  if (iron && rnd() < 0.4) { var cq = int(1, Math.min(iron, 20)); d.mon.push({ k: 'credit', a: cq * 37, cust: 'CU', items: [{ p: 'iron', q: cq, u: 37 }] }); w.ded += h(cq * 37) + h(cq * 1.35); }
  var want = (w.sales + w.add - w.ded) / 100, tag = date + ': ';
  var x = box.adyTotals_(b), rows = JSON.parse(JSON.stringify(box.adyRows_(b).rows)), q = { action: 'importDailyEntries', token: T.am, branchDay: true, locationId: 'L1', activeAreaId: '', rows: rows, sameDayOk: true, nightOk: true };
  var dry = call(Object.assign({ dryRun: true }, q));
  if (!dry.ok) { check(false, tag + 'refused ' + dry.error + ' ' + JSON.stringify((dry.results || []).filter(function (z) { return !z.ok; })[0])); continue; }
  check(h(x.s) === w.sales && Math.abs(x.net - want) < 0.001 && x.units === w.units, tag + 'the page: ' + x.s + ' / ' + x.net + ', by hand ' + w.sales / 100 + ' / ' + want);
  check(h(x.addT) === w.add && h(x.dedT) === w.ded, tag + 'added ' + x.addT + ' want ' + w.add / 100 + ', taken off ' + x.dedT + ' want ' + w.ded / 100);
  check(x.ok, tag + 'the lines shown add up to the cash');
  check(h(dry.breakdown.netCashOwed) === h(want), tag + 'the server ' + dry.breakdown.netCashOwed + ', by hand ' + want);
  check(box.adySame_(x, dry.breakdown), tag + 'every part on the page is the server\'s part');
  if (i === 5) check(box.adyStmt_(x).indexOf('ady_smBad') < 0, 'no warning in the statement');
  q.confirmedNet = x.net; var sv = call(q); check(sv.ok, tag + 'saved ' + (sv.error || '')); if (!sv.ok) continue;
  // some days a late expense is tried on the old form: refused since 2027-01-01
  if (i % 9 === 0) { var le = call({ action: 'importDailyEntries', token: T.am, activeAreaId: '', rows: [{ date: date, sourceType: 'store', sourceId: 'ST', submissionId: 'late' + i, expenseAmount: 7.77, expenseItemId: 'X', expenseReason: 'late' }] }); check(le.created !== 1 && JSON.stringify(le).indexOf('use_branch_day') > 0, tag + 'late expense refused ' + JSON.stringify(le).slice(0, 160)); }
  var back = load(), y = box.adySavedParts_(back);
  check(h(y.net) === h(want) && h(back.net) === h(want) && y.ok && h(y.s) === w.sales, tag + 'read back: page ' + y.net + ', server ' + back.net + ', by hand ' + want);
  // corrected without a change: the same day comes back out
  if (i % 5 === 0) { var nd = { rows: {}, mon: [], prices: {}, sid: 'z', rep: { units: back.units.map(box.adyUk_) } }; box.ADY_.data.branches = [back]; box.ADY_.d.L1 = nd; box.adyFromRows_(back, back.submissions[0].rows, nd); var z = box.adyTotals_(back); check(h(z.s) === w.sales && h(z.addT) === w.add && h(z.dedT) === w.ded, tag + 'reopened to correct: ' + z.net); }
  openNet += h(want);
  if (i % 10 === 9) {
    var ho = call({ action: 'createHandoff', token: T.am, kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', activeAreaId: '' });
    if (openNet > 0) { check(ho.ok && h(ho.handoff.amount) === openNet, tag + 'handed over ' + (ho.ok ? ho.handoff.amount : ho.error) + ', the days say ' + openNet / 100); if (ho.ok) { sent++; openNet = 0; } }
  }
}
console.log(N + ' days, ' + sent + ' requests to the collector');
console.log('branch-day-sums part ' + PART + ': ' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
