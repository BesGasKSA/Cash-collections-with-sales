/**
 * The daily purchasing plan (2027-01-01): made-up branches whose right answer can be worked out by hand.
 * Run: node tests/purchase-plan.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { c.resetExecMemo_(); try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
['ppAdm:admin', 'ppFin:finance', 'ppDep:deputy_operations_manager', 'ppAm:cluster_manager', 'ppAm2:cluster_manager', 'ppBm:store_manager', 'ppCol:collector', 'ppDrv:driver'].forEach(function (x) {
  var p = x.split(':'); c.writeRow(S.USERS, { id: p[0], name: p[0], email: p[0] + '@example.test', role: p[1], active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt), mustChangePw: false });
});
c.writeRow(S.CLUSTERS, { id: 'ppA', name: 'Area One', clusterManagerUserId: 'ppAm' }); c.writeRow(S.CLUSTERS, { id: 'ppB', name: 'Area Two', clusterManagerUserId: 'ppAm2' });
[['even', 'ppA'], ['small', 'ppA'], ['late', 'ppA'], ['gone', 'ppA'], ['off', 'ppA'], ['other', 'ppB'], ['gap', 'ppB'], ['wave', 'ppB']].forEach(function (x) {
  c.writeRow(S.LOCATIONS, { id: x[0], name: 'Branch ' + x[0], city: 'City', clusterId: x[1], collectorUserId: 'ppCol', active: x[0] !== 'off', createdAt: '2026-01-01T00:00:00Z' });
  c.writeRow(S.STORES, { id: 's_' + x[0], name: 'Store ' + x[0], locationId: x[0], storeManagerUserId: x[0] === 'even' ? 'ppBm' : 'nobody' });
});
c.setScriptProp_(c.INV_SETUP_FLAG_, 'yes');
c.writeRow(S.STOCK_ITEMS, { id: 'cyl', name: 'Iron', kind: 'cylinder', active: true }); c.writeRow(S.STOCK_ITEMS, { id: 'reg', name: 'Regulator', kind: 'unit', active: true });
c.writeRow(S.PRODUCTS, { id: 'gas', name: 'Gas', type: 'goods', active: true, stockItemId: 'cyl', stockEffect: 'exchange' });
c.writeRow(S.PRODUCTS, { id: 'bottle', name: 'Empty cylinder', type: 'goods', active: true, stockItemId: 'cyl', stockEffect: 'sell_empty' });
c.writeRow(S.PRODUCTS, { id: 'regp', name: 'Regulator', type: 'goods', active: true, stockItemId: 'reg' });

var today = c.todayRiyadh_(), D = function (n) { return c.costDateAdd_(today, -n); }, wd = function (d) { return new Date(d + 'T00:00:00Z').getUTCDay(); }, seq = 0;
var ent = [], mov = [];
function sell(loc, d, q, p, more) { ent.push(Object.assign({ id: 'e' + (++seq), date: d, sourceType: 'store', sourceId: 's_' + loc, locationId: loc, productId: p || 'gas', qty: q, unitPrice: 10, cashSales: q * 10 }, more || {})); }
function buy(loc, d, q, more) { mov.push(Object.assign({ id: 'm' + (++seq), kind: 'purchase', state: 'full', stockItemId: 'cyl', qty: q, date: d, locationId: loc }, more || {})); }
for (var n = 110; n >= 1; n--) {
  var d = D(n), fri = wd(d) === 5, thu = wd(d) === 4;
  // even: 70 a day, bought the same day, twice on a Thursday
  sell('even', d, 70); if (!fri) buy('even', d, thu ? 140 : 70);
  sell('other', d, 70); if (!fri) buy('other', d, thu ? 140 : 70);
  sell('off', d, 70); if (!fri) buy('off', d, thu ? 140 : 70);
  // small: 3 a day out of lots of 35
  sell('small', d, 3);
  // wave: 105 on a Saturday, 35 on the other days
  sell('wave', d, wd(d) === 6 ? 105 : 35); if (!fri) buy('wave', d, wd(d) === 6 ? 105 : thu ? 70 : 35);
  if (n > 1) { sell('late', d, 70); if (!fri) buy('late', d, thu ? 140 : 70); }
  if (n > 5) { sell('gone', d, 70); if (!fri) buy('gone', d, thu ? 140 : 70); }
  // gap: one day, three weeks back, bought and never entered
  if (n !== 20) sell('gap', d, 70); if (!fri) buy('gap', d, thu ? 140 : 70);
}
for (var s = 0, left = 0; s < 110; s++) { var ds = D(110 - s); if (left < 3) { buy('small', ds, 35); left += 35; } left -= 3; }
// what must not count: a voided sale, a voided purchase, a line with no quantity
sell('even', D(3), 900, 'gas', { voided: true }); buy('even', D(3), 900, { voided: true }); sell('even', D(3), 0);
sell('even', D(2), 4, 'bottle'); sell('even', D(4), 6, 'regp'); mov.push({ id: 'mr', kind: 'purchase', state: null, stockItemId: 'reg', qty: 2, date: D(3), locationId: 'even' });
c.writeRows_(S.ENTRIES, ent); c.writeRows_(S.INV_MOVES, mov);

var T = {}; ['ppAdm', 'ppFin', 'ppDep', 'ppAm', 'ppAm2', 'ppBm', 'ppCol', 'ppDrv'].forEach(function (u) { T[u] = tok(u); });
function plan(u, more) { return call(Object.assign({ action: 'purchasePlan', token: T[u] }, more || {})); }
function br(r, id) { return (r.branches || []).filter(function (b) { return b.locationId === id; })[0]; }
function line(r, id) { var b = br(r, id); return b && b.gas[0]; }

console.log('--- off until an admin switches it on ---');
check(plan('ppAdm').error === 'feature_disabled', 'off by default');
check(call({ action: 'listMeta', token: T.ppAdm }).config.purchasePlan === false, 'the app is told it is off');
check(!call({ action: 'adminSetConfig', token: T.ppAm, data: { purchasePlan: true } }).ok, 'an area manager cannot switch it on');
call({ action: 'adminSetConfig', token: T.ppAdm, data: { purchasePlan: true } });
check(call({ action: 'listMeta', token: T.ppAdm }).config.purchasePlan === true, 'an admin switches it on and the app is told');

// the last Thursday, Friday and Saturday with a whole week after the made-up days began
var thuD = null, friD = null, satD = null; for (var k = 1; k < 9; k++) { var x = D(k); if (wd(x) === 4 && !thuD) thuD = x; if (wd(x) === 5 && !friD) friD = x; if (wd(x) === 6 && !satD) satD = x; }
console.log('--- the arithmetic ---');
var r = plan('ppAdm', { date: thuD }), L = line(r, 'even');
check(r.ok && r.closed.join() === '5' && r.until === c.costDateAdd_(thuD, 1), 'nobody buys on a Friday: Thursday covers it (' + (r.error || r.closed + ' ' + r.until) + ')');
check(L.need === 140 && L.safety === 0 && L.start === 0 && L.buy === 140 && L.lot === 35, 'Thursday: 2 x 70, nothing left, buy 140 ' + JSON.stringify(L));
check(L.bought === 140 && L.left === 0, 'what was bought that day is taken off');
check(L.days.length === 2 && L.days[0].qty === 70 && L.last[0].qty === 70 && L.last[1].qty === 70, 'the two days expected and the last two days sold are shown');
r = plan('ppAdm', { date: friD }); L = line(r, 'even');
check(r.closedDay === true && L.need === 70 && L.start === 70 && L.buy === 0, 'Friday: 70 expected, 70 left from Thursday, buy nothing ' + JSON.stringify(L));
r = plan('ppAdm', { date: satD }); L = line(r, 'even');
check(r.until === satD && L.need === 70 && L.start === 0 && L.buy === 70, 'Saturday: buy 70 ' + JSON.stringify(L));
L = line(r, 'wave'); check(L.need >= 80 && L.need <= 105 && L.need + L.safety <= 140 && L.buy === 105, 'a weekday that sells three times as much is expected as such ' + JSON.stringify(L));
for (var w = 0, ok35 = true, never = true; w < 40; w++) { var q = line(plan('ppAdm', { date: D(w) }), 'small'); if (q.buy % 35) ok35 = false; if (q.buy > 35) never = false; }
check(ok35 && never, 'a small line is bought in whole lots of 35, never more than one');
var books = 0; for (w = 1; w < 30; w++) { var z = line(plan('ppAdm', { date: D(w) }), 'small'); if (z.start > 35) books++; }
check(!books, 'the stock read for the small line is never more than one lot');

var exact = true; for (w = 0; w < 20; w++) plan('ppAdm', { date: D(w) }).branches.forEach(function (b) { b.gas.forEach(function (g) { var sum = g.days.reduce(function (t, x) { return t + x.qty; }, 0), miss = Math.max(0, g.need + g.safety - g.start); if (sum !== g.need || g.buy !== Math.ceil(miss / g.lot) * g.lot || g.left !== Math.max(0, g.buy - g.bought)) exact = false; }); });
check(exact, 'on every line of twenty days the figures shown add up to the quantity');

console.log('--- a wrong opening changes nothing, and is said ---');
L = line(plan('ppAdm', { date: satD }), 'even'); var was = L.buy;
c.writeRow(S.INV_MOVES, { id: 'op1', kind: 'opening', state: 'full', stockItemId: 'cyl', qty: 5000, date: D(100), locationId: 'even' }); c.writeRow(S.INV_MOVES, { id: 'op1e', kind: 'opening', state: 'empty', stockItemId: 'cyl', qty: 10, date: D(100), locationId: 'even' });
L = line(plan('ppAdm', { date: satD }), 'even'); check(L.buy === was && L.start === 0, 'an opening 5,000 too high does not stop the purchase ' + JSON.stringify(L));
c.writeRow(S.INV_MOVES, { id: 'op2', kind: 'opening', state: 'full', stockItemId: 'cyl', qty: 0, date: D(100), locationId: 'other' }); sell('other', D(90), 400); c.writeRow(S.ENTRIES, ent[ent.length - 1]);
L = line(plan('ppAdm', { date: satD }), 'other'); check(L.belowZero > 0 && L.buy === 70, 'a stock below zero is said, and the purchase stays right ' + JSON.stringify(L));

console.log('--- a count ---');
var cnt = {}; cnt['even|cyl'] = 500; L = line(plan('ppAdm', { date: satD, counts: cnt }), 'even'); check(L.state === 'typed' && L.start === 500 && L.buy === 0, 'counted 500: nothing to buy');
cnt['even|cyl'] = 10; L = line(plan('ppAdm', { date: satD, counts: cnt }), 'even'); check(L.start === 10 && L.buy === 70, 'counted 10: 60 missing, two lots of 35');
cnt['even|cyl'] = 0; L = line(plan('ppAdm', { date: satD, counts: cnt }), 'even'); check(L.state === 'typed' && L.buy === 70, 'counted zero is a count');
['-5', 'abc', '', null, 1e12].forEach(function (v) { var o = {}; o['even|cyl'] = v; var y = line(plan('ppAdm', { date: satD, counts: o }), 'even'); check(y.state === 'proven' && y.buy === 70, 'a count of ' + v + ' is not a count'); });
check(plan('ppAdm', { date: satD, counts: JSON.parse('{"__proto__":{"x":1},"constructor":5}') }).ok, 'crafted keys do nothing');
c.writeRow(S.STOCK_COUNTS, { id: 'cn1', status: 'pending_ops', locationId: 'even', date: c.costDateAdd_(satD, -3), lines: [{ stockItemId: 'cyl', state: 'full', counted: 4000 }] });
check(line(plan('ppAdm', { date: satD }), 'even').state === 'proven', 'a count not approved yet is not used');
c.writeRow(S.STOCK_COUNTS, { id: 'cn2', status: 'posted', locationId: 'even', date: c.costDateAdd_(satD, -3), lines: [{ stockItemId: 'cyl', state: 'full', counted: 4000 }] });
L = line(plan('ppAdm', { date: satD }), 'even'); check(L.state === 'counted' && L.start > 1000 && L.buy === 0, 'an approved count makes the system figure good ' + JSON.stringify(L));

console.log('--- days not entered ---');
var tm = today; L = line(plan('ppAdm', { date: tm }), 'late'); var lb = br(plan('ppAdm', { date: tm }), 'late');
check(lb.missing === 1 && lb.lastDay === D(2) && !lb.stale, 'yesterday is not entered: said, and the plan goes on');
check(L.start === (wd(D(1)) === 4 ? 0 : 0) && L.buy >= 70, 'the day not entered is taken off as expected ' + JSON.stringify(L));
lb = br(plan('ppAdm', { date: tm }), 'gone'); check(lb.stale && lb.missing === 5 && !lb.gas.length, 'five days not entered: no figure at all');
L = line(plan('ppAdm', { date: satD }), 'gap'); check(L.start === 0 && L.buy === 70, 'a day bought and never entered is not read as stock ' + JSON.stringify(L));

console.log('--- other items ---');
var ot = br(plan('ppAdm', { date: today }), 'even').other, by = {}; ot.forEach(function (o) { by[o.kind] = o; });
check(by.cylinder && by.cylinder.buy === 4 && by.unit && by.unit.sold === 6 && by.unit.bought === 2 && by.unit.buy === 4, 'sold in seven days and not bought again ' + JSON.stringify(ot));

console.log('--- who sees what ---');
var ids = function (r) { return (r.branches || []).map(function (b) { return b.locationId; }).sort().join(); };
check(ids(plan('ppAdm')) === 'even,gap,gone,late,other,small,wave', 'an admin sees every active branch, not the inactive one: ' + ids(plan('ppAdm')));
check(ids(plan('ppFin')) === ids(plan('ppAdm')) && ids(plan('ppDep')) === ids(plan('ppAdm')), 'finance and the deputy too');
check(ids(plan('ppAm')) === 'even,gone,late,small' && ids(plan('ppAm2')) === 'gap,other,wave', 'an area manager sees their area');
check(ids(plan('ppBm')) === 'even', 'a branch manager sees their branch');
check(ids(plan('ppAm2', { locationId: 'even' })) === '', 'another area asked for by id gives nothing');
check(!plan('ppCol').ok && !plan('ppDrv').ok && !call({ action: 'purchasePlan' }).ok, 'a collector, a driver and a stranger are refused');
var am = line(plan('ppAm', { date: satD }), 'small'), ad = line(plan('ppAdm', { date: satD }), 'small'); check(JSON.stringify(am) === JSON.stringify(ad), 'the same branch has the same figures for everyone');

console.log('--- dates, levels, nothing written ---');
['2026-13-01', 'x', c.costDateAdd_(today, 8), c.costDateAdd_(today, -61)].forEach(function (d) { check(plan('ppAdm', { date: d }).error === 'invalid_date', 'refused: ' + d); });
var lv = ['lean', 'normal', 'safe'].map(function (v) { return line(plan('ppAdm', { date: satD, level: v }), 'wave'); }); check(lv[0].safety <= lv[1].safety && lv[1].safety <= lv[2].safety, 'more safety never means less');
check(plan('ppAdm', { level: 'constructor' }).level === 'normal', 'an unknown level is normal');
var ver = function () { return Object.keys(S).map(function (k) { return k + c.version_(S[k]); }).join(); }; c.resetExecMemo_(); var v0 = ver(); plan('ppAdm', { date: satD }); plan('ppAm', { counts: cnt }); c.resetExecMemo_(); check(ver() === v0, 'the plan writes nothing');

console.log('--- weather and season ---');
var plain = JSON.stringify(plan('ppAdm', { date: satD }).branches);
check(plan('ppAdm').weather.on === false && plan('ppAdm').season.set === false, 'both off by default');
// the calendar in the code is the Umm al-Qura calendar
var fmt = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { day: 'numeric', month: 'numeric', timeZone: 'UTC' }), cal = { ramadan: [], fitr: [], adha: [] };
for (var ms = Date.parse('2026-01-01'); ms < Date.parse('2034-01-01'); ms += 864e5) { var md = fmt.format(new Date(ms)).split(' ')[0].split('/'), iso = new Date(ms).toISOString().slice(0, 10); if (md[1] === '1' && md[0] === '9') cal.ramadan.push(iso); if (md[1] === '1' && md[0] === '10') cal.fitr.push(iso); if (md[1] === '10' && md[0] === '12') cal.adha.push(iso); }
check(JSON.stringify(cal) === JSON.stringify(c.PLAN_HIJRI_), 'the dates are those of the official calendar ' + JSON.stringify(cal));
var anc = c.planAnchors_({}), part = function (d) { var p = c.planPart_(anc, d); return p && p.key; };
check([part('2027-02-05'), part('2027-02-06'), part('2027-02-07'), part('2027-02-08'), part('2027-02-11'), part('2027-02-12'), part('2027-03-08'), part('2027-03-09'), part('2027-03-10'), part('2027-03-18'), part('2027-03-19')].join() === ',r_b2,r_b1,r_1,r_1,r_2,r_5,f_0,f_1,f_2,', 'every day of Ramadan and Eid al-Fitr falls in its part');
check([part('2027-05-11'), part('2027-05-12'), part('2027-05-14'), part('2027-05-15'), part('2027-05-16'), part('2027-05-18'), part('2027-05-19')].join() === ',a_b4,a_b2,a_b1,a_0,a_1,', 'and Eid al-Adha');
check(c.planPart_(c.planAnchors_({ dates: { 'ramadan|2027-02-08': '2027-02-09' } }), '2027-02-08').key === 'r_b1', 'a first day announced a day later moves its parts');
// a season put on the coming days: the calendar of this run is moved so that Eid falls on the Saturday after next
var keep = c.PLAN_HIJRI_.fitr, keepR = c.PLAN_HIJRI_.ramadan; c.PLAN_HIJRI_.fitr = [satD]; c.PLAN_HIJRI_.ramadan = [c.costDateAdd_(satD, -29)];
var setS = function (u, d) { return call({ action: 'setPlanSeason', token: T[u], data: d }); };
check(!setS('ppFin', { on: true }).ok && !setS('ppAm', { on: true }).ok && !setS('ppBm', { on: true }).ok, 'only the admin saves the season');
check(setS('ppAdm', { on: true, pct: { f_0: -101 } }).error === 'invalid_setting' && setS('ppAdm', { on: true, pct: { f_0: 'x' } }).error === 'invalid_setting' && setS('ppAdm', { on: true, dates: (function () { var o = {}; o['fitr|' + satD] = c.costDateAdd_(satD, 3); return o; })() }).error === 'invalid_date', 'nonsense is refused');
check(setS('ppAdm', { on: true, pct: {} }).ok && JSON.stringify(plan('ppAdm', { date: satD }).branches) === plain, 'switched on with nothing filled in: not one figure moves');
check(setS('ppAdm', { on: false, pct: { f_0: 50 } }).ok && JSON.stringify(plan('ppAdm', { date: satD }).branches) === plain, 'filled in and switched off: not one figure moves');
var n0 = line(plan('ppAdm', { date: satD }), 'even'); setS('ppAdm', { on: true, pct: { r_1: 20 } }); check(plan('ppAdm', { date: satD }).season.next.key === 'fitr' && plan('ppAdm', { date: satD }).season.next.set === false, 'a change saved for Ramadan is not a change for the Eid'); setS('ppAdm', { on: true, pct: { f_0: 50 } }); check(plan('ppAdm', { date: satD }).season.next.set === true, 'one saved for the Eid is'); var n1 = line(plan('ppAdm', { date: satD }), 'even');
check(n1.days[0].base === n0.days[0].qty && n1.days[0].season === Math.round(n0.days[0].qty * 0.5) && n1.days[0].qty === n1.days[0].base + n1.days[0].season, 'half as much again on the day of Eid, and the parts add up ' + JSON.stringify(n1.days));
check(n1.need === n1.days.reduce(function (a, d) { return a + d.qty; }, 0) && n1.buy >= n1.need + n1.safety - n1.start && n1.buy - Math.max(0, n1.need + n1.safety - n1.start) < n1.lot, 'expected, safety and stock give the quantity ' + JSON.stringify(n1));
setS('ppAdm', { on: true, pct: { f_0: -100 } }); var n2 = plan('ppAdm', { date: satD }), l2 = line(n2, 'even'); check(l2.days[0].qty === 0 && l2.need === 0, 'a closed day sells nothing');
var n3 = plan('ppAdm', { date: c.costDateAdd_(satD, -1) }); check(n3.until >= satD, 'the day before covers a closed day ' + n3.until);
setS('ppAdm', { on: true, pct: { f_0: 50 }, cities: ['City'] }); check(line(plan('ppAdm', { date: satD }), 'even').days[0].season > 0, 'limited to its city: counts there'); c.writeRow(S.LOCATIONS, Object.assign({}, c.getById_(S.LOCATIONS, 'other'), { city: 'Town' })); check(!line(plan('ppAdm', { date: satD }), 'other').days[0].season, 'and not in another city');
check(!plan('ppAm', { date: satD }).season.cfg && !!plan('ppAdm', { date: satD }).season.cfg, 'the form is for the admin');
// past season days: a week that sold 50% more, said to be so, leaves the forecast at its normal level
var nz = []; for (var z = 0; z < 42; z++) nz.push(z >= 35 ? 150 : 100); var sh = nz.map(function (v, i) { return i >= 35 ? 1.5 : 1; }); check(Math.abs(c.planForecast_(c.planLevel_(nz, sh), 42, 42, 0) - 100) < 1e-6, 'a season behind us is not counted twice');
check(c.planLevel_([5, 0, null], [0, 0.1, 1]).every(function (v) { return v === null; }), 'a closed day says nothing about a normal one');
setS('ppAdm', { on: false, pct: {}, cities: [] }); c.PLAN_HIJRI_.fitr = keep; c.PLAN_HIJRI_.ramadan = keepR; c.writeRow(S.LOCATIONS, Object.assign({}, c.getById_(S.LOCATIONS, 'other'), { city: 'City' }));
check(JSON.stringify(plan('ppAdm', { date: satD }).branches) === plain, 'back to what it was');
// weather: nothing asked while it is off
check(c.planWeatherAsk_({}).off === true && c.planWeatherStore_([]).off === true, 'nothing leaves the system while it is off');
check(!call({ action: 'adminSetConfig', token: T.ppAm, data: { planWeather: true } }).ok && call({ action: 'adminSetConfig', token: T.ppAdm, data: { planWeather: true } }).ok && call({ action: 'listMeta', token: T.ppAdm }).config.planWeather === true, 'an admin switches it on');
check(JSON.stringify(plan('ppAdm', { date: satD }).branches) === plain, 'on with no weather yet: not one figure moves');
c.resetExecMemo_(); check(c.planWeatherAsk_({}).list.length === 0, 'a city with no known place is not asked for');
c.readSheet(S.LOCATIONS).forEach(function (l) { c.writeRow(S.LOCATIONS, Object.assign({}, l, { city: 'الرياض' })); });
// made-up sales that follow a made-up temperature: 1% more for a degree colder
var tem = {}, K = 107, deg = function (i) { return 20 + 8 * Math.sin(i * i * 0.71) + 4 * Math.sin(i * 1.9); }; for (z = -7; z < K; z++) tem[D(K - z)] = deg(z);
c.writeRow(S.STORES, { id: 's_cold', name: 'Store cold', locationId: 'cold', storeManagerUserId: 'nobody' }); c.writeRow(S.LOCATIONS, { id: 'cold', name: 'Branch cold', city: 'الرياض', clusterId: 'ppA', collectorUserId: 'ppCol', active: true }); ent = [];
for (z = 0; z < K; z++) { var av = 0; for (var y = 1; y <= 7; y++) av += tem[D(K - z + y)] / 7; sell('cold', D(K - z), Math.round(4000 * Math.exp(-0.01 * (deg(z) - av)))); } c.writeRows_(S.ENTRIES, ent); c.resetExecMemo_();
var ask = c.planWeatherAsk_({}), one = ask.list[0]; check(ask.list.length === 1 && /^https:\/\/power\.larc\.nasa\.gov\//.test(one.past) && /^https:\/\/api\.met\.no\//.test(one.next), 'one question for a city, to the two services');
check(!/[^\x20-\x7e]|Branch|City|cold/.test(one.past + one.next) && /^[\d.]+$/.test(one.next.match(/lat=([^&]*)/)[1]), 'only coordinates and dates go out');
var nasa = { properties: { parameter: { T2M: {} } } }; Object.keys(tem).forEach(function (d) { if (d <= D(3)) nasa.properties.parameter.T2M[d.replace(/-/g, '')] = tem[d]; }); nasa.properties.parameter.T2M[D(2).replace(/-/g, '')] = -999;
var met = function (days, t) { return { properties: { timeseries: [].concat.apply([], days.map(function (d) { return [0, 6, 12, 18].map(function (h) { return { time: new Date(Date.parse(d + 'T00:00:00Z') + (h - 3) * 36e5).toISOString(), data: { instant: { details: { air_temperature: t(d) } } } }; }); })) } }; };
check(c.planWeatherStore_([{ id: one.id, city: one.city, past: null, next: null }]).error === 'weather_unreachable', 'neither service answers: said, nothing stored');
check(c.planWeatherStore_([{ id: one.id, city: one.city, past: { a: 1 }, next: { properties: { timeseries: 'x' } } }]).error === 'weather_unreachable', 'an answer that is not weather is not stored');
c.resetExecMemo_(); check(c.planWeatherStore_([{ id: one.id, city: one.city, past: nasa, next: met([1, 2, 3].map(function (n) { return c.costDateAdd_(today, n); }), function () { return 5; }) }]).cities === 1, 'the answers are stored');
c.resetExecMemo_(); var wx = c.planWxAll_()[one.id]; check(!wx.days[D(2)] && wx.days[D(3)].n != null, 'a missing value is not a temperature');
check(wx.slope < -0.0055 && wx.slope >= -0.015, 'what a degree is worth is learned from the sales, on the careful side: ' + wx.slope);
check(line(plan('ppAdm', { date: today }), 'cold').days.every(function (d) { return d.weather == null; }), 'a forecast that cannot be put on the same scale yet changes nothing ');
// the two services have met on past days: the forecast is moved by their usual difference (here 2 degrees)
Object.keys(wx.days).forEach(function (d) { if (d > D(20) && d <= D(3)) wx.days[d].m = Math.round((wx.days[d].n - 2) * 10) / 10; }); [D(2), D(1), D(0)].concat([1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) { return c.costDateAdd_(today, n); })).forEach(function (d) { wx.days[d] = { m: 3 }; });
var all = {}; all[one.id] = wx; c.setScriptProp_('PLAN_WX', JSON.stringify(all)); c.bumpVersion_(S.CONFIG); var t2 = c.planTemps_(wx); check(Math.abs(t2[today] - 5) < 0.11, 'moved onto the scale of the past: ' + t2[today]);
var w1 = plan('ppAdm', { date: today }), wl = line(w1, 'cold'); check(w1.weather.cities[0].ready && w1.weather.cities[0].deg < 0 && wl.days.every(function (d) { return d.weather > 0 && d.qty === d.base + (d.season || 0) + d.weather; }), 'a cold day expects more, and the parts add up ' + JSON.stringify(wl.days));
check(wl.days.every(function (d) { return d.weather <= d.base * 0.1 + 1; }), 'never more than a tenth');
check(wl.need === wl.days.reduce(function (a, d) { return a + d.qty; }, 0), 'the total is the sum of its days');
check(JSON.stringify(line(plan('ppAm', { date: today }), 'cold')) === JSON.stringify(wl), 'the same for the area manager');
call({ action: 'adminSetConfig', token: T.ppAdm, data: { planWeather: false } }); check(line(plan('ppAdm', { date: today }), 'cold').days.every(function (d) { return d.weather == null; }), 'switched off: gone at once');

console.log(fail ? fail + ' FAILED, ' + pass + ' passed' : 'purchase-plan: all ' + pass + ' passed'); process.exit(fail ? 1 : 0);
