/**
 * Previews take no lock and write nothing (2026-11-30, speed).
 * A dryRun of importDailyEntries, createHandoff, recordDeposit or bulkSubmitAreaBatch used to hold the
 * company-wide cash lock, so every save waited behind someone's preview. Each preview here must leave
 * every sheet's version as it was and never ask for the lock; the real save still takes it.
 * Run: node tests/dryrun-nolock.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function u(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
u('adm', 'admin'); u('bm', 'store_manager'); u('am', 'cluster_manager'); u('col', 'collector');
c.writeRow(S.CLUSTERS, { id: 'A', name: 'A', clusterManagerUserId: 'am' });
c.writeRow(S.LOCATIONS, { id: 'L', name: 'L', city: 'R', clusterId: 'A', collectorUserId: 'col' });
c.writeRow(S.STORES, { id: 'S', name: 'S', locationId: 'L', storeManagerUserId: 'bm' });
c.resetExecMemo_();
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
var tb = tok('bm'), ta = tok('am'), tc = tok('col');

// count every ask for the script lock
var locks = 0, realGet = c.LockService.getScriptLock;
c.LockService.getScriptLock = function () { locks++; return realGet.apply(this, arguments); };
function quiet(label, p) {
  c.resetExecMemo_();
  var v0 = c.dataVersion_(), l0 = locks, r = call(p);
  c.resetExecMemo_();
  check(c.dataVersion_() === v0, label + ': writes nothing (' + (r.error || 'ok') + ')');
  check(locks === l0, label + ': takes no lock');
  return r;
}

var e1 = call({ action: 'createDailyEntry', token: tb, date: '2026-11-20', sourceType: 'store', sourceId: 'S', cashSales: 500, submissionId: 'dn1' });
check(e1.ok, 'a day goes in (' + (e1.error || 'ok') + ')');
var r = quiet('entry preview', { action: 'importDailyEntries', token: tb, dryRun: true, rows: [{ date: '2026-11-21', sourceType: 'store', sourceId: 'S', cashSales: 300, submissionId: 'dn2' }] });
check(r.ok && r.dryRun && r.breakdown, 'the entry preview still answers with its figure');
r = quiet('branch handover preview', { action: 'createHandoff', token: tb, kind: 'location_to_cluster', locationId: 'L', dryRun: true });
check(r.ok && r.dryRun, 'the branch handover preview still answers (' + (r.error || 'ok') + ')');
quiet('deposit preview', { action: 'recordDeposit', token: tc, dryRun: true });
quiet('area request preview', { action: 'createHandoff', token: ta, kind: 'cluster_to_collector', clusterId: 'A', dryRun: true });
quiet('area batch preview', { action: 'bulkSubmitAreaBatch', token: ta, dryRun: true, clusterId: 'A', rows: [{ date: '2026-11-22', sourceType: 'store', sourceId: 'S', cashSales: 10 }] });

// the real save still takes the lock and writes
var l0 = locks, v0 = c.dataVersion_();
var h = call({ action: 'createHandoff', token: tb, kind: 'location_to_cluster', locationId: 'L' });
c.resetExecMemo_();
check(h.ok, 'the real handover goes in (' + (h.error || 'ok') + ')');
check(locks > l0, 'the real handover takes the lock');
check(c.dataVersion_() !== v0, 'the real handover writes');
// a dryRun that is not exactly true is a real request, and locks
l0 = locks;
call({ action: 'createHandoff', token: tb, kind: 'location_to_cluster', locationId: 'L', dryRun: 'yes' });
check(locks > l0, 'dryRun "yes" is not a preview: it takes the lock');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
