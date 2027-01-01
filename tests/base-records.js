/**
 * Base records from one sheet (BaseRecords.gs, 2026-12-27): people, cars and devices. The plan writes
 * nothing, asks what it is not sure of, never switches off what the sheet leaves out; the import is
 * exact, repeatable and can be undone. Invented names and numbers only.
 * Run: TZ=UTC node tests/base-records.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label, got) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label + (got !== undefined ? ' | ' + JSON.stringify(got) : '')); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function W(s, o) { c.writeRow(s, Object.assign({ active: true }, o)); }
function user(id, role, o) { W(S.USERS, Object.assign({ id: id, name: id, email: '', role: role, language: 'en', salt: salt, pass: 'x', mustChangePw: false }, o)); }
function login(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
function get(s, id) { return c.readSheet(s).filter(function (x) { return x.id === id; })[0]; }
var pw = { salt: salt, pass: c.hashPw_('Bootstrap#1', salt) };
user('adm', 'admin', Object.assign({ email: 'adm@example.test' }, pw)); user('fin', 'finance', Object.assign({ email: 'fin@example.test' }, pw)); user('am', 'cluster_manager', Object.assign({ email: 'am@example.test' }, pw)); user('dep', 'deputy_operations_manager', Object.assign({ email: 'dep@example.test' }, pw));
user('sm', 'store_manager'); user('col', 'collector');
W(S.CLUSTERS, { id: 'A1', name: 'منطقة', clusterManagerUserId: 'am' });
[['L1', 'النخلة 1', 'مدينة ألف'], ['L2', 'النخلة2', 'مدينة ألف'], ['L3', 'البستان', 'مدينة ألف'], ['L4', 'الوادي', 'مدينة باء'], ['L5', 'الجبل', 'مدينة باء']].forEach(function (l) {
  W(S.LOCATIONS, { id: l[0], name: l[1], city: l[2], clusterId: 'A1', collectorUserId: 'col' }); W(S.STORES, { id: 'S' + l[0], name: l[1], locationId: l[0], storeManagerUserId: 'sm' }); });
user('d1', 'driver', { name: 'Karim Sample', iqamaId: '2000000001' }); user('d2', 'driver', { name: 'Bilal Specimen', iqamaId: '2000000012' }); user('d3', 'driver', { name: 'Nadim Basil', iqamaId: '2345678901' }); user('d4', 'driver', { name: 'Left Alone', iqamaId: '2999999999' });
user('w1', 'branch_worker', { name: 'Samir Mock', iqamaId: '2000000033' });
[['C1', 'd1', 'L1'], ['C2', 'd2', 'L1'], ['C3', 'd3', 'L3'], ['C4', 'd4', 'L3']].forEach(function (x) { W(S.CARS, { id: x[0], label: get(S.USERS, x[1]).name, driverUserId: x[1], locationId: x[2] }); });
[['P1', '11111111', 'NXA 1234 / N1', 'car', 'C1', 'd1'], ['P2', '22222222', 'N1/1 0 8 0', 'car', 'C2', 'd2'], ['P3', '33333333', 'Garden/ب ح ل 8001', 'car', 'C3', 'd3'], ['P4', '44444444', 'store', 'store', 'SL1', 'w1']].forEach(function (p) {
  W(S.POS, { id: p[0], posId: p[1], label: p[2], ownerType: p[3], ownerId: p[4], assignedUserId: p[5], holderName: get(S.USERS, p[5]).name, holderIqama: get(S.USERS, p[5]).iqamaId }); });
W(S.CONFIG, Object.assign({}, c.readSheet(S.CONFIG)[0] || { id: 'config' }, { branchDayFrom: '2026-01-01' }));
c.resetExecMemo_();
var adm = login('adm'), fin = login('fin'), am = login('am'), dep = login('dep');

// ---- reading ----
check(c.basePlate_('أ ص ن 1234').key === c.basePlate_('NXA 1234').key && c.basePlate_('1234_NXA').key === c.basePlate_('ا ص ن ١٢٣٤').key, 'a plate is one plate in Arabic, Latin and either order');
check(!c.basePlate_('النخلة 1') && !c.basePlate_('Palm (النخلة)') && c.basePlate_('9268').digits === '9268', 'a branch is no plate; four digits alone are');
check(c.baseDist_('2011111117', '2611111117') === 1 && c.baseDist_('2000052600', '2000056200') === 1 && c.baseDist_('2000000001', '2999999999') > 2, 'one digit typed wrong or two swapped is one step');
check(c.baseNameScore_('نديم باسل', 'Nadim Basil') === 4 && c.baseNameScore_('Karim Sample', 'Bilal Specimen') === 0, 'a name in Arabic and in Latin letters side by side');

function row(n, iq, name, place, centre, job, status, dev, o) { return Object.assign({ row: n, iqama: iq, name: name, place: place, centre: centre, job: job, status: status || 'نشط', device: dev || 'لايوجد', bearer: 'الشركة', position: 'Sales & Delivery Driver', company: 'Made-up Co' }, o); }
var rows = [
  row(2, 2000000001, 'Karim Sample', 'أ ص ن 1234', 'النخلة1', 'سائق دينا', '', 11111111),
  row(3, 2345678910, 'نديم باسل', 'ب ح ل 8001', 'البستان', 'سائق دينا', '', 33333333),          // number mistyped by two digits
  row(4, 2111111111, 'Newcomer One', '6001-EXA', 'الوادى', 'سائق دينا', '', 55555555),
  row(5, 2111111122, 'Trucker', 'أ ع ح 7001', 'النخلة2', 'سائق شاحنة'),
  row(6, '', 'صيانة', 'ا ص ط 3001', 'الوادي', 'سائق دينا'),
  row(7, '', 'No Number', 'أ ص ط 3002', 'الوادي', 'سائق دينا'),
  row(8, 2000000033, 'Samir Mock', 'Palm (النخلة)', 'النخلة1', 'عامل', 'اجازة', 44444444),
  row(9, 2111111133, 'Stand In', 'Palm (النخلة)', 'النخلة1', 'عامل', '', 44444444),
  row(10, 2111111144, 'Clerk', 'HQ الاداره', 'HQ الاداره', 'HQ الاداره'),
  row(11, 2111111155, 'Worker Two', 'البستان', 'البستان', 'عامل', '', 666666660),
  row(12, 2111111166, 'City Only', 'مدينة باء', 'مدينة باء', 'عامل'),
  row(13, 2111111133, 'Stand In Again', 'البستان', 'البستان', 'عامل'),
  row(14, 2000000012, 'Bilal Specimen', 'أ ص ن 1080', 'البستان', 'سائق دينا', '', 222222220),
  row(15, 2111111177, 'Helper', 'أ ص ن 1234', 'النخلة1', 'سائق دينا')
];
function plan(picks, r) { return call({ action: 'baseRecordsPlan', token: adm, rows: r || rows, picks: picks || {} }); }
function snap() { return JSON.stringify([S.USERS, S.CARS, S.POS].map(function (s) { return c.readSheet(s).map(function (r) { return Object.keys(r).filter(function (k) { return k !== 'updatedAt' && r[k] != null; }).sort().map(function (k) { return [k, r[k]]; }); }).sort(function (a, b) { return JSON.stringify(a) < JSON.stringify(b) ? -1 : 1; }); })); }
[fin, am, dep].forEach(function (tk) { ['baseRecordsPlan', 'baseRecordsApply', 'baseRecordsUndo', 'baseRecordsList'].forEach(function (a) { check(/forbidden/.test(call({ action: a, token: tk, rows: rows }).error || ''), a + ' is the admin\'s alone'); }); });
var s0 = snap(), p = plan();
check(p.ok, 'the plan is made', p.error);
check(snap() === s0 && !c.readSheet(S.BASE_BATCHES).length, 'and writes nothing');
function it(k, pp) { return (pp || p).items.filter(function (i) { return i.key === k; })[0] || {}; }
check(it('p:2000000001').action === 'update' && it('p:2000000001').id === 'd1', 'an ID on file is that person');
check(it('p:2345678910').action === 'ask' && it('p:2345678910').suggest === 'd3', 'a number close to one on file with the same name and device is a question, never a new person', it('p:2345678910'));
check(it('p:2111111111').action === 'create' && it('p:2111111111').role === 'driver' && it('p:2111111133').role === 'branch_worker', 'new people: a driver or a branch worker by the sheet');
check(it('p:n:no number').action === 'blocked' && it('p:n:no number').why === 'no_id', 'nobody is added without a number');
check(p.items.some(function (i) { return i.kind === 'person' && i.row === 13 && i.why === 'same_id_twice'; }), 'one number on two rows is named');
check(it('p:2111111144').action === 'skip' && it('p:2111111144').why === 'office', 'office people are not added');
check(!it('p:n:صيانه').action, 'a car in the workshop is no person');
check(it('c:1234أصن').id === 'C1' && it('c:1234أصن').after.plate === 'أ ص ن 1234' && it('c:1234أصن').after.helperUserIds[0] === '@p:2111111177', 'a car on file is known by the plate in its device\'s name; a second person on it is its helper', it('c:1234أصن'));
check(it('c:7001أعح').after.vehicle === 'truck' && it('c:7001أعح').after.sells === false, 'a truck is on file and has no line at night');
check(it('c:3001أصط').action === 'create' && it('c:3001أصط').after.sells === false && !it('c:3001أصط').after.driverUserId, 'a car in the workshop has no line and no driver');
check(it('c:3002أصط').action === 'create' && it('c:3002أصط').after.sells === false, 'a new car whose driver has no number waits without a line', it('c:3002أصط'));
check(it('c:1080أصن').id === undefined && it('c:1080أصن').action === 'ask' && it('c:1080أصن').suggest === 'C2', 'the same driver\'s car whose plate nobody could read is asked', it('c:1080أصن'));
check(it('d:44444444').after.assignedUserId === '@p:2111111133', 'of two people on one device, the one at work holds it', it('d:44444444'));
check(it('d:666666660').flags.indexOf('odd_device') >= 0, 'a device number of nine digits is marked');
check(it('d:222222220').action === 'ask' && it('d:222222220').suggest === 'P2', 'a digit too many at the end is asked against the device on file');
check(p.branches.filter(function (b) { return !b.locationId; }).length === 1 && p.branches.filter(function (b) { return b.text === 'مدينة باء'; })[0].options.length === 2, 'a city is no branch: its branches are offered');
check(p.branches.filter(function (b) { return b.text === 'النخلة2'; })[0].locationId === 'L2' && p.branches.filter(function (b) { return b.text === 'النخلة1'; })[0].locationId === 'L1', 'branch 1 and branch 2 are never mixed');
check(it('k:C4').action === 'left' && it('k:d4').action === 'left', 'what the sheet leaves out is only reported');

// ---- importing ----
function apply(picks, sig, r) { return call({ action: 'baseRecordsApply', token: adm, rows: r || rows, picks: picks || {}, sig: sig, fileName: 'made-up.xlsx' }); }
check(apply({}, 'nope').error === 'plan_changed', 'a list that is not the one read is refused');
var picks = { 'p:2345678910': 'd3', 'c:1080أصن': 'C2', 'd:222222220': 'P2', 'b:مدينه باء': 'L5', 'k:C4': 'stop' }, p2 = plan(picks);
check(p2.questions === 0, 'every question answered', p2.items.filter(function (i) { return i.action === 'ask'; }).concat(p2.branches.filter(function (b) { return !b.locationId; })));
var a1 = apply(picks, p2.sig);
check(a1.ok && !a1.failed.length, 'imported', a1);
var car1 = get(S.CARS, 'C1'), u3 = get(S.USERS, 'd3'), neu = c.userByIqama_('2111111111');
check(u3.iqamaId === '2345678910' && u3.name === 'Nadim Basil' && u3.role === 'driver', 'the confirmed person gets the right number and keeps name and role');
check(car1.plate === 'أ ص ن 1234' && car1.driverUserId === 'd1' && car1.helperUserIds[0] === c.userByIqama_('2111111177').id, 'the car has its plate and its people');
check(neu && !neu.pass && /^EMP-/.test(neu.code) && c.readSheet(S.CARS).some(function (x) { return x.driverUserId === neu.id && x.locationId === 'L4' && /^CR-/.test(x.code); }), 'the newcomer has a number, a car at his branch and no password');
check(call({ action: 'login', email: '2111111111', password: '' }).ok !== true && call({ action: 'login', email: '2111111111', password: 'null' }).ok !== true, 'and cannot sign in until the admin gives him one');
var dev = c.readSheet(S.POS).filter(function (d) { return d.posId === '55555555'; })[0];
check(dev && dev.ownerType === 'car' && get(S.CARS, dev.ownerId).driverUserId === neu.id && dev.assignedUserId === neu.id, 'his device is on his car');
check(get(S.POS, 'P2').posId === '22222222' && get(S.POS, 'P4').ownerId === 'SL1' && get(S.POS, 'P4').assignedUserId === c.userByIqama_('2111111133').id, 'a mistyped device number never replaces the one on file; the store\'s device stays at the store');
check(get(S.CARS, 'C2').locationId === 'L3' && get(S.CARS, 'C2').trail.length === 2 && get(S.CARS, 'C2').trail[0].locationId === 'L1' && get(S.CARS, 'C2').trail[1].from === c.todayRiyadh_(), 'a car that changed branch keeps the dates');
check(get(S.USERS, 'w1').onLeave === true && get(S.USERS, 'w1').active === true && get(S.CARS, 'C4').active === true && get(S.CARS, 'C4').sells === false && get(S.USERS, 'd4').active === true, 'leave is noted, nobody is switched off');
check(c.mailLogCount_ === undefined && !c._debug.mailLog.length, 'no email left the system');
var meta = call({ action: 'listMeta', token: am }), metaD = call({ action: 'listMeta', token: dep });
check(JSON.stringify(meta).indexOf('Made-up Co') < 0 && JSON.stringify(meta).indexOf('2111111111') < 0 && JSON.stringify(metaD).indexOf('Made-up Co') < 0, 'who employs whom and their numbers reach the admin alone');
var s1 = snap(), p3 = plan({});
check(p3.questions === 0 && !p3.items.some(function (i) { return i.action === 'create' || i.action === 'update' || i.action === 'ask'; }), 'the same file again changes nothing and asks nothing', p3.items.filter(function (i) { return ['create', 'update', 'ask'].indexOf(i.action) >= 0; }));
check(apply({}, p3.sig).error === 'nothing_to_import' && snap() === s1, 'and writes nothing');

// ---- the page ----
var ov = call({ action: 'branchDayStatus', token: am, date: c.todayRiyadh_() });
if (ov.ok) {
  var ids = [].concat.apply([], ov.branches.map(function (b) { return b.units.map(function (u) { return u.id; }); }));
  check(ids.indexOf('C1') >= 0 && ids.indexOf('C4') < 0 && !c.readSheet(S.CARS).some(function (x) { return x.sells === false && ids.indexOf(x.id) >= 0; }), 'the page has a line for each car that sells and none for a truck or an idle car');
} else check(false, 'the page data', ov.error);
check(call({ action: 'adminSaveEntity', token: adm, kind: 'car', id: 'C4', data: { driverUserId: '', sells: true } }).error === 'driver_required' && call({ action: 'adminSaveEntity', token: adm, kind: 'car', data: { label: 'x', locationId: 'L1' } }).error === 'driver_required', 'a car that sells still needs its driver');

// ---- undoing ----
var un = function (id, reason) { return call({ action: 'baseRecordsUndo', token: adm, id: id, reason: reason }); };
check(un(a1.id, '').error === 'reason_required', 'undo needs a reason');
call({ action: 'adminSaveEntity', token: adm, kind: 'car', id: 'C1', data: { label: 'renamed by hand' } });
var bl = un(a1.id, 'test'); check(bl.error === 'undo_blocked' && bl.blocks.length === 1 && bl.blocks[0].why === 'changed_since', 'a record changed since stops the whole undo and is named', bl);
call({ action: 'adminSaveEntity', token: adm, kind: 'car', id: 'C1', data: { label: 'أ ص ن 1234' } });
W(S.ENTRIES, { id: 'e1', date: '2026-02-02', sourceType: 'car', sourceId: dev.ownerId, locationId: 'L4', cashSales: 1, enteredBy: 'am', voided: true });
check(un(a1.id, 'test').blocks.some(function (x) { return x.why === 'used_since'; }), 'a new car that already has a day stops it too');
c.deleteRow_(S.ENTRIES, 'e1');
W(S.ENTRIES, { id: 'e2', date: '2026-02-02', sourceType: 'car', sourceId: 'C2', locationId: 'L3', cashSales: 5, enteredBy: 'am' });
check(un(a1.id, 'test').blocks.some(function (x) { return x.why === 'cash_in_flight'; }), 'cash on the way stops it');
c.deleteRow_(S.ENTRIES, 'e2'); c.resetExecMemo_();
var u1 = un(a1.id, 'wrong file');
check(u1.ok && snap() === s0, 'undo puts every record back exactly as it was', u1);
check(un(a1.id, 'again').error === 'already_undone', 'once');
check(c.readSheet(S.AUDIT).some(function (x) { return x.action === 'base_records_undo' && /wrong file/.test(x.detail); }), 'and it is in the audit trail');

// ---- cash in flight refuses its row, not the file ----
W(S.ENTRIES, { id: 'e3', date: '2026-02-02', sourceType: 'car', sourceId: 'C2', locationId: 'L1', cashSales: 5, enteredBy: 'am' });
var p4 = plan(picks), a2 = apply(picks, p4.sig);
check(a2.ok && a2.failed.length === 1 && a2.failed[0].error === 'cash_in_flight' && get(S.CARS, 'C2').locationId === 'L1' && get(S.CARS, 'C1').plate, 'a car whose cash is on the way is refused by name; the others go in', a2.failed);
c.deleteRow_(S.ENTRIES, 'e3'); c.resetExecMemo_();
var p5 = plan({}), a3 = apply({}, p5.sig);
check(p5.counts.car.update === 1 && a3.ok && a3.changed === 1 && get(S.CARS, 'C2').locationId === 'L3', 'sent again later, only that row is left to do', [p5.counts, a3]);
check(un(a2.id, 'x').error === 'undo_newest_first', 'imports are undone newest first');
var ls = call({ action: 'baseRecordsList', token: adm });
check(ls.ok && ls.batches.length === 3 && ls.batches.filter(function (b) { return b.undoneAt; }).length === 1 && !ls.batches[0].changes, 'the list of imports, without the records');
check(plan({}, []).error === 'invalid_input' && plan({ __proto__: { x: 1 } }).ok && plan({ constructor: 'x', '__proto__': 'y' }).ok, 'an empty file and odd keys do no harm');
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
