/**
 * Security review (2026-11-30): the attacks tried against the backend, kept as checks.
 * Run: node tests/security.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function u(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
u('drv', 'driver'); u('adm', 'admin'); u('bm', 'store_manager'); u('bm2', 'store_manager'); u('am', 'cluster_manager'); u('vic', 'store_manager');
c.writeRow(S.CLUSTERS, { id: 'A', name: 'A', clusterManagerUserId: 'am' });
c.writeRow(S.LOCATIONS, { id: 'L', name: 'L', city: 'R', clusterId: 'A', collectorUserId: 'adm' });
c.writeRow(S.LOCATIONS, { id: 'L2', name: 'L2', city: 'R', clusterId: 'A', collectorUserId: 'adm' });
c.writeRow(S.STORES, { id: 'S', name: 'S', locationId: 'L', storeManagerUserId: 'bm' });
c.writeRow(S.STORES, { id: 'S2', name: 'S2', locationId: 'L2', storeManagerUserId: 'bm2' });
c.resetExecMemo_();
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }

console.log('--- sign-in and sessions ---');
var t = tok('drv'), parts = t.split('.');
var body = Buffer.from(parts[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString();
var forged = Buffer.from(body.replace(/^drv\|/, 'adm|')).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.' + parts[1];
check(call({ action: 'whoami', token: forged }).error === 'auth_required', 'a token edited to another person is refused');
check(call({ action: 'whoami', token: parts[0] }).error === 'auth_required', 'a token without its signature is refused');
var t2 = tok('drv'); call({ action: 'logout', token: t2 });
check(call({ action: 'whoami', token: t2 }).error === 'auth_required', 'a token stops working after sign-out');
for (var i = 0; i < 10; i++) call({ action: 'login', email: 'vic@example.test', password: 'wrong' + i });
check(call({ action: 'login', email: 'vic@example.test', password: 'Bootstrap#1' }).error === 'locked', 'ten wrong passwords lock the sign-in');

console.log('--- impossible days ---');
var tb2 = tok('bm2');
['2026-02-31', '2026-11-00', '2026-00-10', '2026-11-45', '1900-01-01', '2026-1-5', ''].forEach(function (d, k) {
  var r = call({ action: 'createDailyEntry', token: tb2, date: d, sourceType: 'store', sourceId: 'S2', cashSales: 10, submissionId: 'sd' + k });
  check(r.ok !== true && (r.error === 'invalid_date' || (d === '' && r.error === 'source_required')), 'a day that does not exist is refused: ' + JSON.stringify(d) + ' (' + (r.error || 'ok') + ')');
});
var ok = call({ action: 'createDailyEntry', token: tb2, date: '2026-02-28', sourceType: 'store', sourceId: 'S2', cashSales: 10, submissionId: 'sd-ok' });
check(ok.ok, 'a real past day still goes in (' + (ok.error || 'ok') + ')');
check(call({ action: 'missingEntryBranches', token: tok('adm'), date: '2026-02-30' }).error === 'invalid_date', 'the no-transactions list refuses an impossible day');

console.log('--- other branches, files and saves ---');
var up = call({ action: 'uploadEntryPhoto', token: tb2, fileBase64: Buffer.from('x').toString('base64'), fileMime: 'image/jpeg', fileName: 'a.jpg' });
check(up.ok && call({ action: 'getFile', token: tok('drv'), id: up.fileId, fileId: up.fileId }).error === 'forbidden', 'a driver cannot open another branch\'s slip');
var tb = tok('bm');
var xb = call({ action: 'createDailyEntry', token: tb, date: '2026-02-27', sourceType: 'store', sourceId: 'S2', cashSales: 10, submissionId: 'xb' });
check(xb.error === 'forbidden', 'a branch manager cannot enter for another branch (' + JSON.stringify(xb).slice(0, 120) + ')');
check(call({ action: 'adminSaveEntity', token: tb, kind: 'location', id: 'L2', data: { active: false } }).ok !== true, 'a branch manager cannot switch a branch off');
check(call({ action: 'adminUpdateUser', token: tb, id: 'bm', data: { role: 'admin' } }).ok !== true, 'nobody but an admin changes a role');
check(call({ action: 'adminSaveEntity', token: tok('adm'), kind: '__proto__', data: { name: 'x' } }).error === 'invalid_kind', 'a crafted kind is refused');
var meta = call({ action: 'listMeta', token: tok('drv') }), js = JSON.stringify(meta);
check(js.indexOf('@example.test') < 0 && js.indexOf('"salt"') < 0 && js.indexOf('"pass"') < 0, 'a driver\'s reference data carries no emails or password data');

console.log('--- the public address ---');
var before = 0, calls = 0;
var real = c.translationsCatchUpStep_; c.translationsCatchUpStep_ = function () { calls++; return null; };
try { c.doGet({}); c.doGet({}); c.doGet({}); } catch (e) { /* the harness may not build a full response */ }
c.translationsCatchUpStep_ = real;
check(calls <= 1, 'three anonymous pings run the translation step once at most (' + calls + ')');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
