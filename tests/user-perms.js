/**
 * One person's own access (2026-12-17): the admin gives or takes a screen or right from one user, on top of
 * the role's table, in the same editable cells only. Run: node tests/user-perms.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }
var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.stack || e) }; } }
function user(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt) }); }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
user('uAdm', 'admin'); user('uAcc1', 'accountant'); user('uAcc2', 'accountant'); user('uOps', 'operations_manager'); user('uCol', 'collector'); user('uFin', 'finance');
c.resetExecMemo_();
var adm = tok('uAdm'), acc1 = tok('uAcc1'), acc2 = tok('uAcc2'), ops = tok('uOps'), col = tok('uCol'), fin = tok('uFin');
function view(id) { return call({ action: 'adminGetUserPermissions', token: adm, userId: id }); }
function set(id, changes, extra) { var v = view(id).view; var p = { action: 'adminSetUserPermissions', token: adm, userId: id, version: v.version, changes: changes }; for (var k in extra || {}) p[k] = extra[k]; return call(p); }
function mine(t) { var m = call({ action: 'listMeta', token: t }); return m.perms && m.perms.mine || []; }

// only the admin reads or changes a person's access
[fin, acc1, ops, col].forEach(function (t) {
  check(!call({ action: 'adminGetUserPermissions', token: t, userId: 'uAcc1' }).ok, 'non-admin cannot read a person\'s access');
  check(!call({ action: 'adminSetUserPermissions', token: t, userId: 'uAcc1', version: 0, changes: [{ key: 'audit', on: false }] }).ok, 'non-admin cannot change it');
});
var v0 = view('uAcc1');
check(v0.ok && v0.view.role === 'accountant' && v0.view.rows.profit_view.on === true && v0.view.rows.profit_view.own === null, 'the page shows the role default');
check(v0.view.rows.reconcile_view.on === false && v0.view.rows.reconcile_view.lock === null, 'a cell the role table may change is open for the person');
check(view('nobody').error === 'not_found', 'unknown user');

// take a screen from one accountant: the server refuses it to her, not to the other accountant
check(call({ action: 'getProfitReport', token: acc1, dateFrom: '2026-11-01', dateTo: '2026-11-02' }).ok !== false, 'before: accountant reads profit');
var r1 = set('uAcc1', [{ key: 'profit_view', on: false }]);
check(r1.ok && r1.changed >= 1 && r1.view.rows.profit_view.on === false && r1.view.rows.profit_view.own === false, 'profit taken from one accountant');
var pr = call({ action: 'getProfitReport', token: acc1, dateFrom: '2026-11-01', dateTo: '2026-11-02' });
check(pr.ok === false, 'server refuses profit to her');
check(call({ action: 'getProfitReport', token: acc2, dateFrom: '2026-11-01', dateTo: '2026-11-02' }).ok !== false, 'the other accountant keeps it');
check(mine(acc1).indexOf('profit_view') < 0 && mine(acc2).indexOf('profit_view') >= 0, 'each person\'s menu follows their own access');

// give one accountant the bank reconciliation view
check(call({ action: 'getReconciliation', token: acc2 }).ok === false, 'before: accountant has no reconciliation');
var r2 = set('uAcc2', [{ key: 'reconcile_view', on: true }]);
check(r2.ok && r2.view.rows.reconcile_view.on === true, 'reconciliation given to one accountant');
check(call({ action: 'getReconciliation', token: acc2 }).ok !== false, 'server lets her read it');
check(call({ action: 'getReconciliation', token: acc1 }).ok === false, 'the other still has none');

// a deputy right given to one person makes them an approver everywhere (to-do, the deputy screen)
var r3 = set('uAcc2', [{ key: 'deputy_validate', on: true }]);
check(r3.ok && mine(acc2).indexOf('deputy_validate') >= 0, 'deputy check given to one accountant');
check(c.isAreaApprover_(c.getById_(S.USERS, 'uAcc2')) === true && c.isAreaApprover_(c.getById_(S.USERS, 'uAcc1')) === false, 'approver follows the person');

// locked cells: admin, fixed rows, screens the server does not serve to the role
check(set('uAdm', [{ key: 'audit', on: false }]).error === 'perm_locked', 'the admin\'s own cells never change');
check(set('uFin', [{ key: 'reconcile_view', on: false }]).error === 'perm_locked', 'finance always sees the reconciliation');
check(set('uCol', [{ key: 'scr_customers', on: true }]).error === 'perm_locked', 'a collector cannot be given the customers screen');
check(set('uCol', [{ key: 'scr_report', on: true }]).ok === true, 'a collector can be given the sales report (scoped to his branches)');
check(mine(col).indexOf('scr_report') >= 0, 'his menu shows it');
// needs: editing costs without seeing them is refused
check(set('uAcc1', [{ key: 'costs_edit', on: true }]).error === 'perm_needs', 'costs editing without profit is refused');
var r4 = set('uAcc1', [{ key: 'profit_view', on: null }, { key: 'costs_edit', on: true }]);
check(r4.ok && r4.view.rows.costs_edit.on === true && r4.view.rows.profit_view.own === null, 'profit back to the role, costs editing given');

// version conflict, bad input
check(call({ action: 'adminSetUserPermissions', token: adm, userId: 'uAcc1', version: 0, changes: [{ key: 'audit', on: false }] }).error === 'perm_conflict', 'stale version refused');
check(set('uAcc1', [{ key: 'nope', on: true }]).error === 'invalid_input', 'unknown key refused');
check(set('uAcc1', [{ key: 'audit', on: 'yes' }]).error === 'invalid_input', 'non-boolean refused');
check(set('uAcc1', [{ key: '__proto__', on: true }]).error === 'invalid_input', 'crafted key refused');

// a tampered config row: a locked cell stored for a person is ignored
var cfg = c.config_(); cfg.userPerms.uCol.keys.scr_customers = true; cfg.userPerms.uFin = { role: 'finance', keys: { reconcile_view: false } }; c.writeRow(S.CONFIG, cfg); c.resetExecMemo_();
check(mine(col).indexOf('scr_customers') < 0, 'a stored locked cell does not open a screen');
check(mine(fin).indexOf('reconcile_view') >= 0, 'a stored locked cell does not close one');

// a role change starts the person again from the new role
var before = mine(acc2).indexOf('reconcile_view') >= 0;
var u2 = c.getById_(S.USERS, 'uAcc2'); u2.role = 'operations_manager'; c.writeRow(S.USERS, u2); c.resetExecMemo_();
var acc2b = tok('uAcc2');
check(before && mine(acc2b).indexOf('reconcile_view') < 0, 'after a role change the old choices no longer apply');

// reset clears the person back to the role
var r5 = set('uAcc1', [], { reset: true });
check(r5.ok && r5.view.rows.costs_edit.on === false && r5.view.rows.costs_edit.own === null, 'reset brings the role back');
// the audit names the person
var au = c.readSheet(S.AUDIT).filter(function (a) { return a.action === 'user_permission_changed'; });
check(au.length >= 5 && au.every(function (a) { return /^u\w+ \| /.test(a.detail); }), 'every change is in the audit with the person');
check(view('uAcc1').history.length >= 3, 'the page lists the person\'s history');
// the role table still works and keeps the people's choices
var g = call({ action: 'adminGetPermissions', token: adm });
var rt = call({ action: 'adminSetPermissions', token: adm, version: g.perms.version, changes: [{ key: 'audit', role: 'accountant', on: false }] });
check(rt.ok && mine(tok('uAcc1')).indexOf('audit') < 0, 'role table change reaches the accountant');
check(c.config_().userPerms.uCol && c.config_().userPerms.uCol.keys.scr_report === true, 'role table save keeps people\'s choices');

function denied(r) { return !!r && r.ok !== true && /forbidden/.test(String(r.error)); }
// ---- master data (the Admin row), person by person (2026-12-17) ----
user('uOps2', 'operations_manager'); user('uArea', 'cluster_manager'); c.resetExecMemo_();
var ops2 = tok('uOps2'), area = tok('uArea');
c.writeRow(S.ZONES, { id: 'zOld', name: 'Old zone', city: 'Riyadh' });
c.writeRow(S.PRODUCTS, { id: 'prOld', name: 'Iron', type: 'goods', unitPrice: 10, unitCost: 7 });
c.resetExecMemo_();
function save(t, kind, id, data) { return call({ action: 'adminSaveEntity', token: t, kind: kind, id: id, data: data }); }
check(denied(save(ops2, 'zone', null, { name: 'Z1', city: 'Riyadh' })), 'md: nothing given, nothing added');
check(call({ action: 'adminGetPermissions', token: adm }).perms.keys.indexOf('md_view') >= 0, 'md: keys listed');
var gp = call({ action: 'adminGetPermissions', token: adm });
check(call({ action: 'adminSetPermissions', token: adm, version: gp.perms.version, changes: [{ key: 'md_view', role: 'accountant', on: true }] }).error === 'perm_locked', 'md: never by role');
check(set('uArea', [{ key: 'md_view', on: true }]).error === 'perm_locked', 'md: an area manager cannot be given master data');
check(set('uOps2', [{ key: 'md_add', on: true }]).error === 'perm_needs', 'md: add needs read');
check(set('uOps2', [{ key: 'md_view', on: true }, { key: 'md_add', on: true }]).ok, 'md: read and add given');
check(mine(ops2).indexOf('md_view') >= 0, 'md: his menu has it');
var z1 = save(ops2, 'zone', null, { name: 'Z1', city: 'Riyadh' });
check(z1.ok, 'md: add works');
check(denied(save(ops2, 'zone', 'zOld', { name: 'Old zone 2', city: 'Riyadh' })), 'md: add alone cannot change a record');
check(denied(call({ action: 'adminDeleteEntity', token: ops2, kind: 'zone', id: 'zOld' })), 'md: add alone cannot delete');
var imp = call({ action: 'adminImportEntities', token: ops2, kind: 'zone', rows: [{ data: { name: 'Z2', city: 'Riyadh' } }, { id: 'zOld', data: { name: 'X', city: 'Riyadh' } }] });
check(imp.ok && imp.results[0].ok && imp.results[1].error === 'forbidden', 'md: an import row with an id is a change, refused without write');
check(set('uOps2', [{ key: 'md_edit', on: true }]).ok, 'md: write given');
check(save(ops2, 'zone', 'zOld', { name: 'Old zone 2', city: 'Riyadh' }).ok, 'md: write changes a record');
check(denied(save(ops2, 'product', 'prOld', { name: 'Iron', type: 'goods', unitPrice: 11, unitCost: 9 })), 'md: unit cost stays with the costs right');
check(save(ops2, 'product', 'prOld', { name: 'Iron', type: 'goods', unitPrice: 11, unitCost: 7 }).ok, 'md: price changes, cost untouched');
check(denied(save(ops2, 'cost_type', null, { name: 'Fuel', group: 'vehicle', nature: 'variable' })), 'md: cost types stay with the costs right');
check(denied(call({ action: 'adminDeleteEntity', token: ops2, kind: 'zone', id: z1.entity.id })), 'md: no delete yet');
check(set('uOps2', [{ key: 'md_delete', on: true }]).ok, 'md: delete given');
check(call({ action: 'adminDeleteEntity', token: ops2, kind: 'zone', id: z1.entity.id }).ok, 'md: delete works');
// settings, users and permissions stay the admin's
check(call({ action: 'adminSetConfig', token: ops2, config: { staleThresholdHours: 30 } }).ok !== true, 'md: settings still refused');
check(call({ action: 'adminCreateUser', token: ops2, name: 'x', email: 'x@example.test', role: 'driver' }).ok !== true, 'md: users still refused');
check(call({ action: 'adminGetUserPermissions', token: ops2, userId: 'uOps2' }).ok !== true, 'md: permissions still refused');
// another operations manager is untouched
check(denied(save(ops, 'zone', null, { name: 'Z9', city: 'Riyadh' })), 'md: the other operations manager has none');
console.log('user-perms: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
