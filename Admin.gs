/**
 * Admin.gs — user management + full control over the entity hierarchy:
 * Location (parent) -> Store, Cars (children) -> POS machines (children of
 * Store or Car, each linked to the employee/driver carrying it) -> Clusters.
 * All admin* actions require role === 'admin' (enforced by requireAdmin_).
 */

var ENTITY_SHEET = {
  location: SHEETS.LOCATIONS,
  store: SHEETS.STORES,
  car: SHEETS.CARS,
  pos: SHEETS.POS,
  cluster: SHEETS.CLUSTERS,
  zone: SHEETS.ZONES,
  product: SHEETS.PRODUCTS,
  income_item: SHEETS.INCOME_ITEMS,
  expense_item: SHEETS.EXPENSE_ITEMS,
  customer: SHEETS.CUSTOMERS,
  city: SHEETS.CITIES,
  channel: SHEETS.CHANNELS,
  cost_type: SHEETS.COST_TYPES,
  // what a branch holds and counts (LPG Task 1b): the sales items name it
  stock_item: SHEETS.STOCK_ITEMS
};

// child sheet + the field on the child that points at the parent, used to
// block deletes that would orphan children.
var ENTITY_CHILDREN = {
  // a place with cost lines keeps its row, or the months already reported would lose them
  // (a voided line does not count: `live`)
  location: [{ sheet: SHEETS.STORES, field: 'locationId' }, { sheet: SHEETS.CARS, field: 'locationId' }, { sheet: SHEETS.COST_LINES, field: 'centreId', centreType: 'location', live: true },
    { sheet: SHEETS.ENTRIES, field: 'locationId', live: true }, { sheet: SHEETS.HANDOFFS, field: 'locationId', live: true }, { sheet: SHEETS.INV_MOVES, field: 'locationId', live: true }],
  store: [{ sheet: SHEETS.POS, field: 'ownerId', ownerType: 'store' }, { sheet: SHEETS.COST_LINES, field: 'centreId', centreType: 'store', live: true }, { sheet: SHEETS.ENTRIES, field: 'sourceId', sourceType: 'store', live: true }],
  car: [{ sheet: SHEETS.POS, field: 'ownerId', ownerType: 'car' }, { sheet: SHEETS.COST_LINES, field: 'centreId', centreType: 'car', live: true }, { sheet: SHEETS.ENTRIES, field: 'sourceId', sourceType: 'car', live: true }, { sheet: SHEETS.HANDOFFS, field: 'carId', live: true }],
  cluster: [{ sheet: SHEETS.LOCATIONS, field: 'clusterId' }, { sheet: SHEETS.COST_LINES, field: 'centreId', centreType: 'cluster', live: true }, { sheet: SHEETS.HANDOFFS, field: 'clusterId', live: true }],
  // a cost type with lines on it stays on file (deactivate instead)
  cost_type: [{ sheet: SHEETS.COST_LINES, field: 'typeId', live: true }],
  zone: [{ sheet: SHEETS.LOCATIONS, field: 'zoneId' }],
  pos: [{ sheet: SHEETS.ENTRIES, field: 'sourceId', sourceType: 'pos', live: true }],
  // a product with existing sales history stays selectable in entry forms
  // (deactivate instead) but blocking delete protects the report from
  // orphaned productIds it can no longer label.
  // a product holding stock counted on it before the inventory items (old moves) stays too
  product: [{ sheet: SHEETS.ENTRIES, field: 'productId' }, { sheet: SHEETS.INV_MOVES, field: 'productId' }],
  // same reasoning as product: an item already used by an entry stays
  // selectable history, so deactivate rather than delete.
  income_item: [{ sheet: SHEETS.ENTRIES, field: 'otherCashItemId' }],
  expense_item: [{ sheet: SHEETS.ENTRIES, field: 'expenseItemId' }],
  // a customer with credit history stays on file (deactivate instead)
  customer: [{ sheet: SHEETS.ENTRIES, field: 'creditCustomerId' }, { sheet: SHEETS.ENTRIES, field: 'paymentCustomerId' },
    { sheet: SHEETS.CUSTOMER_PAYMENTS, field: 'customerId' }, { sheet: SHEETS.SALES_INVOICES, field: 'customerId' },
    { sheet: SHEETS.QUOTATIONS, field: 'customerId' }, { sheet: SHEETS.CONTRACTS, field: 'customerId' }],
  // a channel with sales on it stays on file (deactivate instead)
  channel: [{ sheet: SHEETS.ENTRIES, field: 'channelId' }],
  // a city is referenced by name, not id — see actionAdminDeleteEntity_
  city: [],
  // an inventory item with movements, or one a sales item sells from or takes back, stays on file
  stock_item: [{ sheet: SHEETS.INV_MOVES, field: 'stockItemId' }, { sheet: SHEETS.PRODUCTS, field: 'stockItemId' }, { sheet: SHEETS.PRODUCTS, field: 'returnItemId' }]
};

function requireAdmin_(user) {
  if (user.role !== 'admin') throw new Error('forbidden');
}
// Every module but the user accounts: the admin and the finance manager
// (2026-09-29). Creating, changing and inviting users stays with the admin.
// listMeta goes to every screen on every sign-in (2026-12-02, speed: ~500 KB for every role). Outside admin and
// finance, who edit these, a rate of 0 is left out of a customer's map (every screen reads a missing rate as 0),
// and a translation row drops empty columns, the column of its own language (the name itself), srcLang 'ar' and
// auto true, which are what every reader assumes when they are missing.
function metaRates_(m) {
  if (!m || typeof m !== 'object') return null;
  var o = {}, n = 0;
  safeOwnKeys_(m).forEach(function (k) { if (Number(m[k])) { o[k] = m[k]; n++; } });
  return n ? o : null;
}
function metaTranslations_(user) {
  var full = user.role === 'admin' || user.role === 'finance' || can_(user, 'md_view');
  return readSheet(SHEETS.TRANSLATIONS).map(function (r) {
    var sl = r.srcLang || 'ar';
    if (full) return { src: r.src, ar: r.ar || '', en: r.en || '', ur: r.ur || '', srcLang: sl, auto: r.auto !== false };
    var o = { src: r.src };
    ['ar', 'en', 'ur'].forEach(function (k) { if (k !== sl && r[k]) o[k] = r[k]; });
    if (sl !== 'ar') o.srcLang = sl;
    if (r.auto === false) o.auto = false;
    return o;
  });
}
// The settings screen and everything on it (master data, imports, settings, archive): the admin
// alone (the owner, 2026-12-11: "the users and settings screen only me, no one else"). Finance
// had it from 2026-09-29 to 2026-12-11.
function requireManager_(user) {
  if (user.role !== 'admin') throw new Error('forbidden');
}
// Master data given to one person by the admin (2026-12-17, the owner: the Admin row on the user's page).
// Four rights, each its own check: md_view opens the screen, md_edit changes a record that exists, md_add adds
// one, md_delete removes one. Head-office roles only (prices, customer rates and who handles the cash live in
// there), never by role, only person by person. Settings, archive, users and permissions stay the admin's.
function requireMd_(user, key) {
  if (user.role === 'admin') return;
  if (!can_(user, key)) throw new Error('forbidden');
}
// unit costs and cost types are the costs' own right (costs_edit), master data or not
var MD_COST_FIELDS_ = { product: ['unitCost', 'emptyCost'], stock_item: ['unitCost', 'gasCost', 'cylinderCost', 'emptyCost'] };
function mdCostError_(user, kind, existing, data) {
  if (user.role === 'admin' || can_(user, 'costs_edit')) return null;
  if (kind === 'cost_type') return 'forbidden';
  var f = hasOwn_(MD_COST_FIELDS_, kind) ? MD_COST_FIELDS_[kind] : [];
  for (var i = 0; i < f.length; i++) {
    if (!data || !hasOwn_(data, f[i])) continue;
    var was = existing ? Number(existing[f[i]] || 0) : 0, now = Number(data[f[i]] || 0);
    if (was !== now) return 'forbidden';
  }
  return null;
}
function requireAdminOrFinance_(user) {
  if (user.role !== 'admin' && user.role !== 'finance') throw new Error('forbidden');
}

// Company-wide *visibility* (dashboard/report/audit) is broader than
// company-wide *authority* (resolving disputes, managing users/entities).
// Accountant and Operations Manager can see everything Finance/Admin see,
// but only Admin/Finance can act on a dispute — deliberately kept on
// requireAdminOrFinance_ above, not folded into this. Deputy Operations
// Manager (added with the area-manager bulk-upload feature) is a second
// worked example of the same split: full company-wide visibility, but its
// only *authority* is approving/rejecting a bulk batch — gated separately
// in Collection.gs, never implied by membership here. See CLAUDE.md.
var COMPANY_WIDE_ROLES = ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager'];
function isCompanyWide_(role) { return COMPANY_WIDE_ROLES.indexOf(role) >= 0; }
function requireCompanyWide_(user) {
  if (!isCompanyWide_(user.role)) throw new Error('forbidden');
}

// ---------- Permissions the admin changes (2026-12-11, the owner) ----------
// The owner asked for the permissions matrix to be editable by the admin, and to
// take effect for real. Only the rows below can change, and in them only the cells
// listed under `edit`. Every other cell, and every other row of the matrix (entering
// data, handing over, receiving, depositing, users, settings, disputes, second
// approvals, reconciling, the reports and stock, whose data scope follows the role),
// stays fixed in code. `roles` is today's behaviour: with nothing saved the
// app behaves exactly as before. The admin column is never editable, so the
// admin can never lock himself out. The self-checks on each record (nobody approves
// their own handover, batch or deposit) run after this check and are untouched.
// Stored in the config row as overrides only: config.permissions[key][role] = true|false,
// with config.permVersion counting saves. A stored value is read only for an
// editable cell, so a tampered row cannot open a fixed one.
var PERM_HQ_ = ['finance', 'accountant', 'operations_manager', 'deputy_operations_manager'];
var PERM_KEYS_ = ['reconcile_view', 'audit', 'risk_view', 'profit_view', 'costs_edit', 'odoo_var', 'odoo_pvs', 'deputy_validate', 'deputy_approve',
  'scr_dashboard', 'scr_entries', 'scr_collections', 'scr_colReports', 'scr_report', 'scr_comparison', 'scr_inventory', 'scr_customers',
  'md_view', 'md_edit', 'md_add', 'md_delete'];
// The screens in the menu (scr_*, the owner the same day: "my decision which role opens which screen"):
// the app hides a screen a role may not open and will not show it. What each role may READ is still the
// server's role-based scope, so a screen can be taken from a role that has it today and given back,
// never given to a role the server does not serve (menu: true marks these rows for the screen).
var PERM_CW_ = ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager'];
var PERM_RPT_ = PERM_CW_.concat(['cluster_manager', 'store_manager']);
var PERM_EVERY_ = ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager', 'cluster_manager', 'store_manager', 'collector', 'driver', 'branch_worker'];
var PERM_DEFS_ = {
  // seeing the bank reconciliation; finance imports and matches it, so it always sees it
  reconcile_view: { roles: ['admin', 'finance', 'deputy_operations_manager'], edit: ['accountant', 'operations_manager', 'deputy_operations_manager'], fixed: { finance: 'acts' } },
  audit: { roles: ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager'], edit: PERM_HQ_ },
  // finance settles the register's items, so it always sees them
  risk_view: { roles: ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager'], edit: PERM_HQ_, fixed: { finance: 'acts' } },
  // profit and the cost lines (a salary is in there)
  profit_view: { roles: ['admin', 'finance', 'accountant'], edit: PERM_HQ_ },
  // adding, changing, ending and voiding cost lines; needs profit_view
  costs_edit: { roles: ['admin', 'finance'], edit: PERM_HQ_, needs: 'profit_view' },
  // the two Odoo screens, each its own row (2026-12-16, the owner: "every screen with a different access option");
  // a choice saved for the old single 'odoo' row before the split still holds for both until changed
  odoo_var: { roles: ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager'], edit: PERM_HQ_, was: 'odoo' },
  odoo_pvs: { roles: ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager'], edit: PERM_HQ_, was: 'odoo' },
  // checking the area manager's request to the collector; the admin stands in when no one else may
  deputy_validate: { roles: ['admin', 'operations_manager', 'deputy_operations_manager'], edit: PERM_HQ_ },
  // approving or rejecting an area manager's uploaded day (area batch)
  deputy_approve: { roles: ['admin', 'operations_manager', 'deputy_operations_manager'], edit: PERM_HQ_ },
  scr_dashboard: { menu: true, grant: true, roles: PERM_CW_, edit: PERM_EVERY_.slice(1) },
  // the branch, its cars and the area manager enter their days here: fixed for them
  scr_entries: { menu: true, roles: PERM_CW_.concat(['cluster_manager', 'store_manager', 'driver', 'branch_worker']), edit: PERM_HQ_ },
  scr_collections: { menu: true, roles: PERM_EVERY_, edit: PERM_EVERY_.slice(1) },
  scr_colReports: { menu: true, roles: PERM_EVERY_, edit: PERM_EVERY_.slice(1) },
  scr_report: { menu: true, grant: true, roles: PERM_RPT_, edit: PERM_EVERY_.slice(1) },
  scr_comparison: { menu: true, grant: true, roles: PERM_RPT_, edit: PERM_EVERY_.slice(1) },
  // the branch and area managers count stock and record purchases there: fixed for them
  // stock carries unit costs, kept from drivers, branch workers and collectors; area and branch managers record their stock there
  scr_inventory: { menu: true, roles: PERM_RPT_, edit: PERM_HQ_, why: { on: 'stock', off: 'costs' } },
  scr_customers: { menu: true, roles: PERM_CW_, edit: PERM_HQ_ },
  // master data, given person by person only (userOnly: the role table never carries them)
  md_view: { userOnly: true, roles: ['admin'], edit: PERM_HQ_, why: { on: 'admin', off: 'md' } },
  md_edit: { userOnly: true, roles: ['admin'], edit: PERM_HQ_, why: { on: 'admin', off: 'md' }, needs: 'md_view' },
  md_add: { userOnly: true, roles: ['admin'], edit: PERM_HQ_, why: { on: 'admin', off: 'md' }, needs: 'md_view' },
  md_delete: { userOnly: true, roles: ['admin'], edit: PERM_HQ_, why: { on: 'admin', off: 'md' }, needs: 'md_view' }
};
var PERM_ALL_ROLES_ = ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager', 'cluster_manager', 'store_manager', 'collector', 'driver', 'branch_worker'];
function permDef_(key) { return typeof key === 'string' && hasOwn_(PERM_DEFS_, key) ? PERM_DEFS_[key] : null; }
// why a cell cannot change: null when it can
function permLockReason_(key, role) {
  var d = permDef_(key);
  if (!d || PERM_ALL_ROLES_.indexOf(role) < 0) return 'unknown';
  if (role === 'admin') return 'admin';
  if (d.fixed && hasOwn_(d.fixed, role)) return d.fixed[role];
  // a row may name its own reason for a role outside its edit list: why it stays on, or off
  if (d.edit.indexOf(role) < 0 && d.why) return d.roles.indexOf(role) >= 0 ? d.why.on : d.why.off;
  if (d.edit.indexOf(role) < 0) return d.menu && d.roles.indexOf(role) < 0 ? 'scope' : 'chain';
  // a screen is taken away and given back; given to a new role only where the server scopes its reads (grant: true)
  if (d.menu && !d.grant && d.roles.indexOf(role) < 0) return 'scope';
  return null;
}
// The branches a role reads when the admin gives it a screen it does not have by default (2026-12-12,
// the owner: "so i can give screen access by me"): an area manager his areas, a branch manager his branch,
// a collector the branches he collects, a driver or branch worker the branch of his car or POS.
// null = every branch (company-wide roles); [] = none.
function permBranchIds_(user) {
  if (isCompanyWide_(user.role)) return null;
  var me = user.id, locs = readSheet(SHEETS.LOCATIONS), out = {};
  if (user.role === 'cluster_manager') locs.forEach(function (l) { if (clusterManagerOwnsCluster_(me, l.clusterId)) out[l.id] = 1; });
  else if (user.role === 'store_manager') readSheet(SHEETS.STORES).forEach(function (s) { if (s.storeManagerUserId === me && s.locationId) out[s.locationId] = 1; });
  else if (user.role === 'collector') locs.forEach(function (l) { if (branchCollector_(l.id) === me) out[l.id] = 1; });
  else {
    var cars = readSheet(SHEETS.CARS), stores = readSheet(SHEETS.STORES);
    cars.forEach(function (c) { if (c.driverUserId === me && c.locationId) out[c.locationId] = 1; });
    readSheet(SHEETS.POS).forEach(function (p) {
      if (p.assignedUserId !== me) return;
      var own = p.ownerType === 'car' ? cars : stores;
      for (var i = 0; i < own.length; i++) if (own[i].id === p.ownerId) { if (own[i].locationId) out[own[i].locationId] = 1; break; }
    });
  }
  return Object.keys(out);
}
// whether the admin has given this role one of these screens
function permAnyScreen_(user, keys) { for (var i = 0; i < keys.length; i++) if (can_(user, keys[i])) return true; return false; }
function permOverrides_(cfg) {
  var p = (cfg || config_()).permissions;
  return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
}
// uo: one person's own choices ({key: true|false}, see permUserOv_), or nothing for the role alone
function permRoleHasIn_(key, role, o, uo) {
  var d = permDef_(key);
  if (!d || PERM_ALL_ROLES_.indexOf(role) < 0) return false;
  var on = d.roles.indexOf(role) >= 0;
  if (!permLockReason_(key, role)) {
    var row = hasOwn_(o, key) && !d.userOnly ? o[key] : null;
    if (row && typeof row === 'object' && hasOwn_(row, role) && typeof row[role] === 'boolean') on = row[role];
    else if (d.was && hasOwn_(o, d.was)) {
      var old = o[d.was];
      if (old && typeof old === 'object' && hasOwn_(old, role) && typeof old[role] === 'boolean') on = old[role];
    }
    // the person's own choice beats the role's, in the same editable cells only
    if (uo && hasOwn_(uo, key) && typeof uo[key] === 'boolean') on = uo[key];
  }
  // a row that needs another (editing costs needs seeing them) is off without it
  if (on && d.needs && !permRoleHasIn_(d.needs, role, o, uo)) on = false;
  return on;
}
// ---------- One person's own access (2026-12-17, the owner) ----------
// "with every user profile I need to see the screens he accesses and all available screens, and add one
// screen to a specific user". Stored in the config row beside the role table: config.userPerms[userId] =
// {role, keys: {key: true|false}}. A choice is read only in a cell the role table may change for that
// person's role (permLockReason_), so the fixed money rows, the admin column and the server's read scope hold
// for a person exactly as for a role. The role is kept with the choices: a person whose role changes starts
// again from the new role's defaults. Same lock and version (permVersion) as the role table.
function permUserMap_(cfg) {
  var p = (cfg || config_()).userPerms;
  return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
}
function permUserOv_(user, cfg) {
  if (!user || typeof user.id !== 'string') return null;
  var m = permUserMap_(cfg), e = hasOwn_(m, user.id) ? m[user.id] : null;
  if (!e || typeof e !== 'object' || e.role !== user.role || !e.keys || typeof e.keys !== 'object') return null;
  return e.keys;
}
function permRoleHas_(key, role) {
  // a cached answer that passed this check must follow a change of the table (Code.gs deps)
  var ex = EXEC_;
  if (ex && ex.deps && !Object.prototype.hasOwnProperty.call(ex.deps, SHEETS.CONFIG)) version_(SHEETS.CONFIG);
  return permRoleHasIn_(key, role, permOverrides_());
}
// the role's table plus the person's own choices: every check of a right goes through here
function can_(user, key) {
  if (!user) return false;
  var ex = EXEC_;
  if (ex && ex.deps && !Object.prototype.hasOwnProperty.call(ex.deps, SHEETS.CONFIG)) version_(SHEETS.CONFIG);
  return permRoleHasIn_(key, user.role, permOverrides_(), permUserOv_(user));
}
function permUserEff_(user, cfg) {
  var c = cfg || config_(), o = permOverrides_(c), uo = permUserOv_(user, c);
  return PERM_KEYS_.filter(function (k) { return permRoleHasIn_(k, user.role, o, uo); });
}
function requirePerm_(user, key) { if (!can_(user, key)) throw new Error('forbidden'); }
function permEffectiveIn_(o) {
  var out = {};
  PERM_KEYS_.forEach(function (k) { out[k] = PERM_ALL_ROLES_.filter(function (r) { return permRoleHasIn_(k, r, o); }); });
  return out;
}
// what every screen needs to follow the table (sent in listMeta to every role: nothing secret)
// mine: what the signed-in person has, their own choices included (sent to them alone)
function permMeta_(user) {
  var cfg = config_(), defs = {};
  PERM_KEYS_.forEach(function (k) {
    var d = PERM_DEFS_[k], locks = {};
    PERM_ALL_ROLES_.forEach(function (r) { var why = permLockReason_(k, r); if (why) locks[r] = why; });
    defs[k] = { roles: d.roles.slice(), locks: locks, needs: d.needs || null, menu: !!d.menu, userOnly: !!d.userOnly };
  });
  var out = { version: Number(cfg.permVersion || 0), keys: PERM_KEYS_.slice(), defs: defs, eff: permEffectiveIn_(permOverrides_(cfg)) };
  if (user && user.role) out.mine = permUserEff_(user, cfg);
  return out;
}
// The actions behind the editable rows, checked before a cached answer is served too
// a screen's own reads follow its row too (2026-12-12): unticked, the server refuses them as well.
// Reads that several screens share (getSalesReport, getDashboardAll, the stock reads, listEntries) stay
// open to the roles that have them by default, since Home and other screens use them.
var PERM_ACTION_GATE_ = { getReconciliation: ['reconcile_view'], listAudit: ['audit'], listRiskItems: ['risk_view'], listCosts: ['profit_view'], getCostReport: ['profit_view'], getProfitReport: ['profit_view'],
  collectionsData: ['scr_collections', 'scr_colReports'], collectionReports: ['scr_colReports'], getCustomerBalances: ['scr_customers'], getCustomerStatement: ['scr_customers'] };
function permGateAction_(action, user) {
  if (hasOwn_(PERM_ACTION_GATE_, action) && !permAnyScreen_(user, PERM_ACTION_GATE_[action])) throw new Error('forbidden');
}
function permHistory_() {
  return readSheet(SHEETS.AUDIT).filter(function (a) { return a.action === 'permission_changed'; })
    .sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); }).slice(0, 200)
    .map(function (a) { return { at: a.at, userId: a.userId, detail: a.detail }; });
}
function actionAdminGetPermissions_(req, user) {
  requireAdmin_(user);
  return { ok: true, perms: permMeta_(user), history: permHistory_() };
}
// changes: [{key, role, on}], or reset: true for every editable cell back to its default.
// All or nothing; version must be the one the screen was drawn from.
function actionAdminSetPermissions_(req, user) {
  requireAdmin_(user);
  var lock = scriptLock_();
  lock.waitLock(30000);
  freshenExec_();
  try {
    var cfg = configRW_(), ver = Number(cfg.permVersion || 0);
    if (Number(req.version) !== ver) return { ok: false, error: 'perm_conflict', version: ver };
    var cur = permOverrides_(cfg), next = {};
    // copy what is stored, editable cells only
    PERM_KEYS_.forEach(function (k) {
      PERM_ALL_ROLES_.forEach(function (r) {
        if (permLockReason_(k, r) || PERM_DEFS_[k].userOnly) return;
        var row = hasOwn_(cur, k) ? cur[k] : null;
        if (row && typeof row === 'object' && hasOwn_(row, r) && typeof row[r] === 'boolean') { next[k] = next[k] || {}; next[k][r] = row[r]; }
      });
    });
    var reset = req.reset === true;
    var changes = Array.isArray(req.changes) ? req.changes : [];
    if (!reset && !changes.length) return { ok: false, error: 'invalid_input' };
    if (changes.length > PERM_KEYS_.length * PERM_ALL_ROLES_.length) return { ok: false, error: 'invalid_input' };
    if (reset) next = {};
    else {
      for (var i = 0; i < changes.length; i++) {
        var c = changes[i] || {};
        if (!permDef_(c.key) || typeof c.role !== 'string' || PERM_ALL_ROLES_.indexOf(c.role) < 0 || typeof c.on !== 'boolean') return { ok: false, error: 'invalid_input' };
        if (permLockReason_(c.key, c.role) || PERM_DEFS_[c.key].userOnly) return { ok: false, error: 'perm_locked', key: c.key, role: c.role };
        next[c.key] = next[c.key] || {};
        next[c.key][c.role] = c.on;
      }
    }
    // a stored cell equal to its default says nothing: left out
    PERM_KEYS_.forEach(function (k) {
      if (!next[k]) return;
      safeOwnKeys_(next[k]).forEach(function (r) { if (next[k][r] === (PERM_DEFS_[k].roles.indexOf(r) >= 0)) delete next[k][r]; });
      if (!safeOwnKeys_(next[k]).length) delete next[k];
    });
    // a row that needs another: asked on without it is refused, not silently off
    for (var j = 0; j < PERM_KEYS_.length; j++) {
      var kk = PERM_KEYS_[j], dd = PERM_DEFS_[kk];
      if (!dd.needs) continue;
      for (var q = 0; q < PERM_ALL_ROLES_.length; q++) {
        var rr = PERM_ALL_ROLES_[q], asked = dd.roles.indexOf(rr) >= 0;
        if (next[kk] && hasOwn_(next[kk], rr)) asked = next[kk][rr];
        if (asked && !permRoleHasIn_(dd.needs, rr, next)) return { ok: false, error: 'perm_needs', key: kk, role: rr, needs: dd.needs };
      }
    }
    var before = permEffectiveIn_(cur), after = permEffectiveIn_(next), diff = [];
    PERM_KEYS_.forEach(function (k) {
      PERM_ALL_ROLES_.forEach(function (r) {
        var a = before[k].indexOf(r) >= 0, b = after[k].indexOf(r) >= 0;
        if (a !== b) diff.push({ key: k, role: r, from: a, to: b });
      });
    });
    if (!diff.length) return { ok: true, changed: 0, perms: permMeta_(user) };
    cfg.permissions = next;
    cfg.permVersion = ver + 1;
    writeRow(SHEETS.CONFIG, cfg);
    // one row per cell: who, which cell, from what to what
    diff.forEach(function (d) {
      logAudit_('permission_changed', user.id, d.key + ' | ' + d.role + ': ' + (d.from ? 'on' : 'off') + ' → ' + (d.to ? 'on' : 'off') + (reset ? ' (reset)' : '') + ' | v' + (ver + 1));
    });
    freshenExec_();
    return { ok: true, changed: diff.length, changes: diff, perms: permMeta_(user) };
  } finally { lock.releaseLock(); }
}

// One person's page: every row, whether they have it, where that comes from, and whether it can change.
function permUserView_(target, cfg) {
  var c = cfg || config_(), o = permOverrides_(c), uo = permUserOv_(target, c) || {}, rows = {};
  PERM_KEYS_.forEach(function (k) {
    var lock = permLockReason_(k, target.role), own = !lock && hasOwn_(uo, k) && typeof uo[k] === 'boolean' ? uo[k] : null;
    rows[k] = { on: permRoleHasIn_(k, target.role, o, uo), role: permRoleHasIn_(k, target.role, o, null), own: own, lock: lock || null };
  });
  return { userId: target.id, role: target.role, version: Number(c.permVersion || 0), rows: rows };
}
function permUserHistory_(id) {
  return readSheet(SHEETS.AUDIT).filter(function (a) { return a.action === 'user_permission_changed' && String(a.detail || '').indexOf(id + ' | ') === 0; })
    .sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); }).slice(0, 100)
    .map(function (a) { return { at: a.at, userId: a.userId, detail: a.detail }; });
}
function actionAdminGetUserPermissions_(req, user) {
  requireAdmin_(user);
  var target = typeof req.userId === 'string' ? getById_(SHEETS.USERS, req.userId) : null;
  if (!target) return { ok: false, error: 'not_found' };
  return { ok: true, view: permUserView_(target), history: permUserHistory_(target.id) };
}
// changes: [{key, on: true|false|null}] (null = follow the role again), or reset: true for all of them.
function actionAdminSetUserPermissions_(req, user) {
  requireAdmin_(user);
  var lock = scriptLock_();
  lock.waitLock(30000);
  freshenExec_();
  try {
    var target = typeof req.userId === 'string' ? getById_(SHEETS.USERS, req.userId) : null;
    if (!target) return { ok: false, error: 'not_found' };
    var cfg = configRW_(), ver = Number(cfg.permVersion || 0);
    if (Number(req.version) !== ver) return { ok: false, error: 'perm_conflict', version: ver };
    var o = permOverrides_(cfg), cur = permUserOv_(target, cfg) || {}, next = {};
    // keep what is stored and still means something: editable cells, true or false
    safeOwnKeys_(cur).forEach(function (k) { if (permDef_(k) && !permLockReason_(k, target.role) && typeof cur[k] === 'boolean') next[k] = cur[k]; });
    var reset = req.reset === true, changes = Array.isArray(req.changes) ? req.changes : [];
    if (!reset && !changes.length) return { ok: false, error: 'invalid_input' };
    if (changes.length > PERM_KEYS_.length) return { ok: false, error: 'invalid_input' };
    if (reset) next = {};
    else {
      for (var i = 0; i < changes.length; i++) {
        var ch = changes[i] || {};
        if (!permDef_(ch.key) || !(typeof ch.on === 'boolean' || ch.on === null)) return { ok: false, error: 'invalid_input' };
        if (permLockReason_(ch.key, target.role)) return { ok: false, error: 'perm_locked', key: ch.key, role: target.role };
        if (ch.on === null) delete next[ch.key]; else next[ch.key] = ch.on;
      }
    }
    // a row that needs another: asked on without it is refused, not silently off
    for (var j = 0; j < PERM_KEYS_.length; j++) {
      var kk = PERM_KEYS_[j], dd = PERM_DEFS_[kk];
      if (!dd.needs) continue;
      var asked = hasOwn_(next, kk) ? next[kk] : permRoleHasIn_(kk, target.role, o, null);
      if (asked && !permRoleHasIn_(dd.needs, target.role, o, next)) return { ok: false, error: 'perm_needs', key: kk, needs: dd.needs };
    }
    var diff = [];
    PERM_KEYS_.forEach(function (k) {
      var a = permRoleHasIn_(k, target.role, o, cur), b = permRoleHasIn_(k, target.role, o, next);
      var sa = hasOwn_(cur, k) ? cur[k] : null, sb = hasOwn_(next, k) ? next[k] : null;
      if (a !== b || sa !== sb) diff.push({ key: k, from: a, to: b, own: sb });
    });
    if (!diff.length) return { ok: true, changed: 0, view: permUserView_(target, cfg) };
    var all = {};
    var m = permUserMap_(cfg);
    safeOwnKeys_(m).forEach(function (id) { if (id !== target.id) all[id] = m[id]; });
    if (safeOwnKeys_(next).length) all[target.id] = { role: target.role, keys: next };
    cfg.userPerms = all;
    cfg.permVersion = ver + 1;
    writeRow(SHEETS.CONFIG, cfg);
    // one row per cell: whose, which, from what to what, and whether it is now the person's own choice or the role's
    diff.forEach(function (d) {
      logAudit_('user_permission_changed', user.id, target.id + ' | ' + d.key + ': ' + (d.from ? 'on' : 'off') + ' → ' + (d.to ? 'on' : 'off') +
        (d.own === null ? ' (role)' : ' (own)') + (reset ? ' (reset)' : '') + ' | v' + (ver + 1));
    });
    freshenExec_();
    return { ok: true, changed: diff.length, changes: diff, view: permUserView_(target), history: permUserHistory_(target.id) };
  } finally { lock.releaseLock(); }
}

// ---------- Users ----------

function validRole_(r) {
  return ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager', 'cluster_manager', 'store_manager', 'collector', 'driver', 'branch_worker'].indexOf(r) >= 0;
}

// New users are *invited*, not handed a temporary password: the email carries
// a single-use link, the person picks their own password on the accept page,
// and their status moves invited -> accepted (link used) -> active (first
// real sign-in). See userStatus_ in Code.gs for how the admin list reads it.
// ---------- WhatsApp to the collector (2026-10-12) ----------
// A Saudi mobile in the international form WhatsApp wants: 9665XXXXXXXX.
// Accepts 05.., 5.., +966.., 00966.., with Arabic digits, spaces and dashes.
function waNumber_(raw) {
  var s = String(raw == null ? '' : raw).replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); })
    .replace(/[\u06F0-\u06F9]/g, function (c) { return String(c.charCodeAt(0) - 0x06F0); }).replace(/[^\d+]/g, '');
  if (!s) return null;
  s = s.replace(/^\+/, '').replace(/^00/, '');
  if (/^05\d{8}$/.test(s)) s = '966' + s.slice(1);
  else if (/^5\d{8}$/.test(s)) s = '966' + s;
  return /^9665\d{8}$/.test(s) ? s : (/^\d{10,15}$/.test(s) && !/^0/.test(s) ? s : null);
}
function phoneError_(d) { return d && d.phone != null && String(d.phone).trim() !== '' && !waNumber_(d.phone) ? 'invalid_phone' : null; }
function actionAdminCreateUser_(req, user) {
  requireAdmin_(user);
  var d = req.data || {};
  var email = String(d.email || '').trim(), iq = normIqama_(d.iqamaId);
  if (!String(d.name || '').trim()) return { ok: false, error: 'name_required' };
  // an email sends an invitation; an iqama number gives a temporary password
  if (!email && !iq) return { ok: false, error: 'login_required' };
  if (phoneError_(d)) return { ok: false, error: 'invalid_phone' };
  if (d.role === 'collector' && !waNumber_(d.phone)) return { ok: false, error: 'phone_required' };
  if (!validRole_(d.role)) return { ok: false, error: 'role_required' };
  // the company has one admin, the owner (2026-12-11): the role is never given to anyone else
  if (d.role === 'admin') return { ok: false, error: 'admin_reserved' };
  if (email && userByEmail_(email)) return { ok: false, error: 'email_exists' };
  if (iq && userByIqama_(iq)) return { ok: false, error: 'iqama_exists' };
  if (!email) return createIqamaUser_(d, iq, user);

  var newUser = {
    id: Utilities.getUuid(),
    name: d.name,
    email: String(d.email).trim(),
    role: d.role,
    active: true,
    language: d.language || 'en', languageChosen: !!d.language,
    locationId: d.locationId || null,
    clusterId: d.clusterId || null,
    iqamaId: d.iqamaId || null,
    phone: waNumber_(d.phone) || null,
    salt: null,
    pass: null,
    mustChangePw: false,
    createdAt: new Date().toISOString()
  };
  var token = issueInvite_(newUser, user);
  // the employee number and the write under one lock
  var userLock = scriptLock_();
  userLock.waitLock(30000);
  try {
    freshenExec_();
    newUser.code = nextCode_('user');
    writeRow(SHEETS.USERS, newUser);
  } finally {
    try { userLock.releaseLock(); } catch (e) {}
  }
  var base = inviteAppUrl_(req);
  var sent = sendInvitation_(newUser, token, user, base);
  logAudit_('admin_invite_user', user.id, newUser.id);
  fillTranslations_(translatableOf_({ name: newUser.name }));
  return { ok: true, user: publicUser_(newUser), inviteSent: sent, inviteUrl: base + '?invite=' + encodeURIComponent(token) };
}

var INVITE_TTL_DAYS = 7;
var DEFAULT_APP_URL = 'https://besgasksa.github.io/Cash-collections-with-sales/';

// Stamps a fresh single-use invitation on u (caller writes the row). Only a
// keyed hash of the token is stored, so a copy of the Users sheet can't be
// turned into working invitation links.
function issueInvite_(u, inviter) {
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/[^A-Za-z0-9]/g, '');
  var now = Date.now();
  u.inviteStatus = 'invited';
  u.inviteTokenHash = inviteHash_(token);
  u.invitedAt = new Date(now).toISOString();
  u.invitedBy = inviter ? inviter.id : (u.invitedBy || null);
  u.inviteExpiresAt = new Date(now + INVITE_TTL_DAYS * 86400000).toISOString();
  return token;
}

function inviteHash_(token) {
  return 'i1:' + hmac_(String(token), secret_() + '|invite');
}

function userByInviteToken_(token) {
  if (!token || String(token).length < 20) return null;
  var h = inviteHash_(token);
  var rows = readSheet(SHEETS.USERS);
  for (var i = 0; i < rows.length; i++) if (rows[i].inviteTokenHash === h) return rows[i];
  return null;
}

// The accept link points back at whichever copy of the client the admin is
// using: the live site or a local preview. Nothing else: an invitation email
// is genuine company mail, and a link to someone else's site would hand them
// the one-time token (2026-09-28).
function inviteAppUrl_(req) {
  var u = String((req && req.appUrl) || '').split('#')[0].split('?')[0];
  if (u.indexOf(DEFAULT_APP_URL) === 0 && /^[^\s"'<>]+$/.test(u) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s"'<>]*$/.test(u)) {
    return /\/$/.test(u) ? u : u.replace(/[^\/]*$/, '');
  }
  return DEFAULT_APP_URL;
}

// Resend (new link, fresh 7 days; the old link stops working). Only for
// people who haven't set a password through an invitation yet.
function actionAdminResendInvite_(req, user) {
  requireAdmin_(user);
  var target = getById_(SHEETS.USERS, req.id);
  if (!target) return { ok: false, error: 'not_found' };
  if (target.active === false) return { ok: false, error: 'user_inactive' };
  var st = userStatus_(target);
  if (st !== 'invited' && st !== 'invite_expired') return { ok: false, error: 'already_accepted' };
  var token = issueInvite_(target, user);
  writeRow(SHEETS.USERS, target);
  var base2 = inviteAppUrl_(req);
  var sent = sendInvitation_(target, token, user, base2);
  logAudit_('admin_resend_invite', user.id, target.id);
  return { ok: true, user: publicUser_(target), inviteSent: sent, inviteUrl: base2 + '?invite=' + encodeURIComponent(token) };
}

// Public (no session): what the accept page needs to greet the person.
function actionInviteInfo_(req) {
  var u = userByInviteToken_(req.inviteToken);
  if (!u) return { ok: true, status: 'invalid' };
  var st = inviteTokenState_(u);
  var out = { ok: true, status: st, language: userLang_(u) };
  if (st === 'valid') {
    out.name = u.name; out.email = u.email; out.role = u.role; out.expiresAt = u.inviteExpiresAt;
    var inviter = u.invitedBy ? getById_(SHEETS.USERS, u.invitedBy) : null;
    out.inviterName = inviter ? inviter.name : null;
  }
  if (st === 'used') out.email = u.email;
  return out;
}

function inviteTokenState_(u) {
  if (u.active === false) return 'invalid';
  if (u.inviteStatus !== 'invited') return 'used';
  if (u.inviteExpiresAt && new Date(u.inviteExpiresAt).getTime() < Date.now()) return 'expired';
  return 'valid';
}

// Public (no session): the person accepts and sets their own password.
function actionAcceptInvite_(req) {
  var u = userByInviteToken_(req.inviteToken);
  if (!u) return { ok: false, error: 'invite_invalid' };
  var st = inviteTokenState_(u);
  if (st === 'used') return { ok: false, error: 'invite_used' };
  if (st === 'expired') return { ok: false, error: 'invite_expired' };
  if (st !== 'valid') return { ok: false, error: 'invite_invalid' };
  var pw = String(req.password || '').trim();
  if (pw.length < 8) return { ok: false, error: 'weak_password' };
  var salt = randomSalt_();
  u.salt = salt;
  u.pass = hashPw_(pw, salt);
  u.mustChangePw = false;
  u.inviteStatus = 'accepted';
  u.acceptedAt = new Date().toISOString();
  writeRow(SHEETS.USERS, u);
  logAudit_('invite_accepted', u.id, null);
  return { ok: true, email: u.email };
}

var ROLE_NAMES_ = {
  admin: ['مدير النظام', 'System Administrator', 'سسٹم ایڈمن'],
  finance: ['المالية', 'Finance', 'فنانس'],
  accountant: ['محاسب', 'Accountant', 'اکاؤنٹنٹ'],
  operations_manager: ['مدير العمليات', 'Operations Manager', 'آپریشنز منیجر'],
  deputy_operations_manager: ['نائب مدير العمليات', 'Deputy Operations Manager', 'نائب آپریشنز منیجر'],
  cluster_manager: ['مدير منطقة', 'Area Manager', 'علاقہ منیجر'],
  store_manager: ['مدير فرع', 'Branch Manager', 'برانچ منیجر'],
  collector: ['المحصّل', 'Collector', 'کلکٹر'],
  driver: ['السائق', 'Driver', 'ڈرائیور'],
  branch_worker: ['عامل فرع', 'Branch Worker', 'برانچ ورکر']
};

function htmlEsc_(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Returns true when the email went out. A failure never blocks the account:
// the admin sees 'not sent' and can press Resend.
// The invitation, in the invitee's own language (their language setting):
// one greeting, one sentence, what they are joining, one button, the three
// steps that follow, and the link written out in case the button fails.
var INVITE_COPY_ = {
  ar: {
    dir: 'rtl', align: 'right',
    subject: 'دعوة للانضمام إلى نظام تحصيل النقدية | الناقل الأفضل للغاز',
    pre: '{who} أضافك بصفتك {role}. اضغط «قبول الدعوة» واختر كلمة المرور.',
    hi: 'أهلاً {name}،',
    lead: '{who} أضافك إلى نظام تحصيل النقدية في الناقل الأفضل للغاز بصفتك {role}.',
    email: 'البريد', role: 'الصلاحية', until: 'الدعوة صالحة حتى',
    button: 'قبول الدعوة',
    steps: ['اضغط «قبول الدعوة».', 'اختر كلمة مرور من 8 أحرف أو أكثر.', 'ادخل إلى النظام ببريدك وكلمة المرور الجديدة.'],
    fallback: 'إذا لم يعمل الزر، انسخ هذا الرابط وافتحه في المتصفح:',
    foot: 'هذا الرابط لك وحدك، ويعمل مرة واحدة حتى {date}. إذا لم تكن تنتظر هذه الدعوة فتجاهل هذه الرسالة.',
    other: 'You are invited to Best Gas Collections. Tap the green button to accept.',
    otherDir: 'ltr', org: 'الناقل الأفضل للغاز'
  },
  en: {
    dir: 'ltr', align: 'left',
    subject: 'You\'re invited to Best Gas Collections',
    pre: '{who} added you as {role}. Tap Accept invitation and choose your password.',
    hi: 'Hello {name},',
    lead: '{who} added you to Best Gas Collections as {role}.',
    email: 'Email', role: 'Role', until: 'Invitation valid until',
    button: 'Accept invitation',
    steps: ['Tap Accept invitation.', 'Choose a password of 8 or more characters.', 'Sign in with your email and new password.'],
    fallback: 'If the button does not work, copy this link into your browser:',
    foot: 'This link is yours alone and works once, until {date}. If you were not expecting it, ignore this email.',
    other: 'دعوة للانضمام إلى نظام تحصيل النقدية. اضغط الزر الأخضر لقبولها.',
    otherDir: 'rtl', org: 'Best Gas Carrier Co.'
  },
  ur: {
    dir: 'rtl', align: 'right',
    subject: 'بیسٹ گیس کیش کلیکشن میں شمولیت کی دعوت',
    pre: '{who} نے آپ کو بطور {role} شامل کیا ہے۔ «دعوت قبول کریں» پر ٹیپ کریں۔',
    hi: 'السلام علیکم {name}،',
    lead: '{who} نے آپ کو بیسٹ گیس کیش کلیکشن سسٹم میں بطور {role} شامل کیا ہے۔',
    email: 'ای میل', role: 'کردار', until: 'دعوت کی آخری تاریخ',
    button: 'دعوت قبول کریں',
    steps: ['«دعوت قبول کریں» پر ٹیپ کریں۔', 'کم از کم 8 حروف کا پاس ورڈ منتخب کریں۔', 'اپنی ای میل اور نئے پاس ورڈ سے لاگ اِن کریں۔'],
    fallback: 'اگر بٹن کام نہ کرے تو یہ لنک کاپی کر کے براؤزر میں کھولیں:',
    foot: 'یہ لنک صرف آپ کے لیے ہے اور {date} تک ایک بار کام کرتا ہے۔ اگر آپ کو اس کی توقع نہیں تھی تو اس ای میل کو نظر انداز کریں۔',
    other: 'You are invited to Best Gas Collections. Tap the green button to accept.',
    otherDir: 'ltr', org: 'بیسٹ گیس'
  }
};
function inviteCopy_(lang) { return INVITE_COPY_[lang] || INVITE_COPY_.ar; }
function roleNameIn_(role, lang) {
  var r = ROLE_NAMES_[role] || [role, role, role];
  return lang === 'en' ? r[1] : lang === 'ur' ? (r[2] || r[1]) : r[0];
}
// The name to greet someone by: the first word, kept together with the word
// after it when that first word is عبد, أبو, أم, بن and the like.
function firstName_(name) {
  var p = String(name || '').trim().split(/\s+/);
  if (p.length > 1 && /^(\u0639\u0628\u062F|\u0623\u0628\u0648|\u0627\u0628\u0648|\u0623\u0645|\u0627\u0645|\u0628\u0646|\u0627\u0628\u0646|\u0628\u0646\u062A|\u0622\u0644)$/.test(p[0])) return p[0] + ' ' + p[1];
  return p[0] || '';
}
function fill_(s, vars) {
  return String(s).replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
}

function sendInvitation_(u, token, inviter, appUrl) {
  var link = appUrl + '?invite=' + encodeURIComponent(token);
  var lang = userLang_(u);
  var c = inviteCopy_(lang);
  var who = inviter && inviter.name ? inviter.name : 'Best Gas';
  var expTxt = String(u.inviteExpiresAt || '').slice(0, 10);
  var vars = { who: who, role: roleNameIn_(u.role, lang), name: firstName_(u.name), date: expTxt };
  var text = [
    fill_(c.hi, vars), '',
    fill_(c.lead, vars), '',
    c.steps.map(function (st, i) { return (i + 1) + '. ' + st; }).join('\n'), '',
    link, '',
    c.email + ': ' + u.email,
    c.until + ': ' + expTxt, '',
    fill_(c.foot, vars), '',
    c.other
  ].join('\n');
  try {
    sendMail_(u.email, c.subject, text, inviteEmailHtml_(u, link, c, vars, appUrl), { always: true });
    return true;
  } catch (e) {
    logAudit_('invite_email_failed', u.id, String(e));
    return false;
  }
}

// Table layout with inline styles, as every mail client needs, but fluid:
// the card is 100% wide up to 560px, so a phone never scrolls sideways;
// Outlook for Windows, which ignores max-width, gets a fixed 560px table
// through a conditional comment. Arabic text carries no letter-spacing (it
// would break the letters apart). The logo is a hosted PNG next to the app;
// the organisation's name under it still carries the brand when images are
// blocked.
function inviteEmailHtml_(u, link, c, vars, appUrl) {
  var e = htmlEsc_, M = MAIL_, rtl = c.dir === 'rtl', F = mailFont_(rtl), D = ' dir="' + c.dir + '"', A = c.align, B = rtl ? 'left' : 'right';
  var lang = c === INVITE_COPY_.en ? 'en' : c === INVITE_COPY_.ur ? 'ur' : 'ar';
  var badge = { en: 'You are invited', ar: 'دعوة للانضمام', ur: 'شمولیت کی دعوت' }[lang];
  function fact(label, value, ltrValue, i) {
    var top = i ? 'border-top:1px solid ' + M.LINE + ';' : '';
    return '<tr><td class="m-muted m-line"' + D + ' style="padding:11px 16px;' + top + 'font-family:' + F + ';font-size:13px;color:' + M.MUTED + ';text-align:' + A + ';">' + e(label) + '</td>' +
      '<td class="m-ink m-line"' + D + ' style="padding:11px 16px;' + top + 'font-family:' + F + ';font-size:14px;font-weight:bold;color:' + M.INK + ';text-align:' + B + ';">' +
      (ltrValue ? '<span dir="ltr">' + e(value) + '</span>' : e(value)) + '</td></tr>';
  }
  function step(n, textStr) {
    return '<tr><td width="40" valign="top" style="padding:0 0 14px;"><div style="width:28px;height:28px;border-radius:14px;background:' + M.G + ';color:#ffffff;font-family:Arial,sans-serif;font-size:13px;font-weight:bold;line-height:28px;text-align:center;">' + n + '</div></td>' +
      '<td class="m-body"' + D + ' valign="top" style="padding:4px 0 14px;font-family:' + F + ';font-size:14.5px;line-height:1.65;color:' + M.BODY + ';text-align:' + A + ';">' + e(textStr) + '</td></tr>';
  }
  return mailOpen_(lang, c.dir, c.subject, fill_(c.pre, vars), 560) +
    mailBrand_(c.org, '', appUrl, rtl) +
    mailStatus_('action', badge, rtl) +
    // the greeting and the one sentence
    '<tr><td class="m-px"' + D + ' style="padding:16px 30px 0;font-family:' + F + ';text-align:' + A + ';">' +
      '<div class="m-ink m-h1" style="font-size:25px;font-weight:bold;line-height:1.35;color:' + M.INK + ';">' + e(fill_(c.hi, vars)) + '</div>' +
      '<div class="m-body" style="font-size:16px;line-height:1.85;color:' + M.BODY + ';margin-top:10px;">' + e(fill_(c.lead, vars)) + '</div>' +
    '</td></tr>' +
    // what they are joining
    '<tr><td class="m-px" style="padding:22px 30px 0;">' +
      '<table role="presentation" class="m-paper" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + M.PAPER + '" style="background:' + M.PAPER + ';border:1px solid ' + M.LINE + ';border-radius:16px;">' +
        fact(c.role, vars.role, false, 0) + fact(c.email, u.email, true, 1) + fact(c.until, vars.date, true, 2) +
      '</table>' +
    '</td></tr>' +
    // the one action
    '<tr><td class="m-px" style="padding:26px 30px 0;">' + mailButton_(c.button, link, rtl) + '</td></tr>' +
    // what happens next
    '<tr><td class="m-px" style="padding:28px 30px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"' + D + '>' +
      c.steps.map(function (st, i) { return step(i + 1, st); }).join('') +
    '</table></td></tr>' +
    mailClose_({ rtl: rtl, link: link, fallback: c.fallback, why: fill_(c.foot, vars), foot: c.other, footDir: c.otherDir, width: 560 });
}

// Every link in the chain a person is named on.
function userAssignments_(userId) {
  var out = [];
  readSheet(SHEETS.CLUSTERS).forEach(function (c) { if (c.clusterManagerUserId === userId || c.collectorUserId === userId) out.push(c.id); });
  readSheet(SHEETS.LOCATIONS).forEach(function (l) { if (l.collectorUserId === userId) out.push(l.id); });
  readSheet(SHEETS.STORES).forEach(function (s) { if (s.storeManagerUserId === userId) out.push(s.id); });
  readSheet(SHEETS.CARS).forEach(function (c) { if (c.driverUserId === userId) out.push(c.id); });
  readSheet(SHEETS.POS).forEach(function (p) { if (p.assignedUserId === userId) out.push(p.id); });
  return out;
}

function actionAdminUpdateUser_(req, user) {
  requireAdmin_(user);
  var target = getById_(SHEETS.USERS, req.id);
  if (!target) return { ok: false, error: 'not_found' };
  var d = req.data || {};
  // the one admin's account is changed by that admin alone, and the role goes to nobody else (2026-12-11)
  if (target.role === 'admin' && target.id !== user.id) return { ok: false, error: 'admin_protected' };
  if (d.role === 'admin' && target.role !== 'admin') return { ok: false, error: 'admin_reserved' };
  if (d.name != null) {
    if (!String(d.name).trim()) return { ok: false, error: 'name_required' };
    target.name = d.name;
  }
  if (d.iqamaId !== undefined) {
    var iqn = normIqama_(d.iqamaId);
    // without email the iqama number is how this person signs in
    if (!iqn && !String(d.email != null ? d.email : target.email || '').trim()) return { ok: false, error: 'login_required' };
    var iqOwner = iqn ? userByIqama_(iqn) : null;
    if (iqOwner && iqOwner.id !== target.id) return { ok: false, error: 'iqama_exists' };
    d.iqamaId = iqn || null;
  }
  if (d.email != null) {
    var email = String(d.email).trim();
    // an account signing in by iqama may have no email
    if (!email && !(d.iqamaId !== undefined ? d.iqamaId : target.iqamaId)) return { ok: false, error: 'login_required' };
    var existing = email ? userByEmail_(email) : null;
    if (existing && existing.id !== target.id) return { ok: false, error: 'email_exists' };
    if (String(target.email || '').trim().toLowerCase() !== email.toLowerCase()) bumpEpoch_(target);
    target.email = email;
  }
  var roleChange = d.role != null && d.role !== target.role;
  var disabling = d.active != null && !d.active && target.active !== false;
  if (roleChange || disabling) {
    // an admin cannot lock themselves out, and the company always keeps one
    if (target.id === user.id) return { ok: false, error: 'cannot_change_self' };
    if (target.role === 'admin') {
      var otherAdmins = readSheet(SHEETS.USERS).filter(function (u) { return u.role === 'admin' && u.active !== false && u.id !== target.id; });
      if (!otherAdmins.length) return { ok: false, error: 'last_admin' };
    }
    // someone holding cash or with a handover open keeps their role and
    // access until it is passed on, or it would be stuck with nobody able to move it
    if (personBusy_(target.id)) return { ok: false, error: 'person_holds_cash' };
  }
  if (roleChange && userAssignments_(target.id).length) return { ok: false, error: 'user_has_assignments' };
  if (d.role != null) {
    if (!validRole_(d.role)) return { ok: false, error: 'role_required' };
    target.role = d.role;
  }
  if (d.language != null) { target.language = d.language; target.languageChosen = true; }
  if (d.active != null) target.active = !!d.active;
  if (d.noEmail != null) { if ((target.noEmail === true) !== (d.noEmail === true)) logAudit_('user_emails_' + (d.noEmail === true ? 'stopped' : 'restarted'), user.id, target.id); target.noEmail = d.noEmail === true; }
  if (d.locationId !== undefined) target.locationId = d.locationId;
  if (d.clusterId !== undefined) target.clusterId = d.clusterId;
  if (phoneError_(d)) return { ok: false, error: 'invalid_phone' };
  var nextRole = d.role || target.role, nextPhone = d.phone !== undefined ? waNumber_(d.phone) : target.phone;
  if (nextRole === 'collector' && (d.phone !== undefined || d.role === 'collector') && !nextPhone) return { ok: false, error: 'phone_required' };
  if (d.iqamaId !== undefined) target.iqamaId = d.iqamaId;
  if (d.phone !== undefined) target.phone = waNumber_(d.phone) || null;
  writeRow(SHEETS.USERS, target);
  logAudit_('admin_update_user', user.id, target.id);
  fillTranslations_(translatableOf_({ name: target.name }));
  return { ok: true, user: publicUser_(target) };
}

// An account with no email: no invitation can reach it, so it starts with a
// temporary password the admin hands over, changed at the first sign-in.
// easy to read out and type on a phone: no 0/o, 1/l/i
function readablePassword_() {
  var abc = 'abcdefghjkmnpqrstuvwxyz23456789', out = '';
  // from UUID randomness, not Math.random (security review 2026-10-04)
  var hex = (Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  for (var i = 0; i < 10; i++) out += abc.charAt(parseInt(hex.substr(i * 4, 4), 16) % abc.length);
  return out;
}
function createIqamaUser_(d, iq, user) {
  var temp = readablePassword_(), salt = randomSalt_();
  var newUser = {
    id: Utilities.getUuid(), name: String(d.name).trim(), email: '', role: d.role, active: true,
    language: d.language || 'en', languageChosen: !!d.language, locationId: d.locationId || null, clusterId: d.clusterId || null,
    iqamaId: iq, phone: waNumber_(d.phone) || null, salt: salt, pass: hashPw_(temp, salt), mustChangePw: true,
    inviteStatus: 'accepted', createdAt: new Date().toISOString()
  };
  var lock = scriptLock_();
  lock.waitLock(30000);
  try { freshenExec_(); newUser.code = nextCode_('user'); writeRow(SHEETS.USERS, newUser); }
  finally { try { lock.releaseLock(); } catch (e) {} }
  logAudit_('admin_create_user_iqama', user.id, newUser.id);
  return { ok: true, user: publicUser_(newUser), tempPassword: temp };
}

// Drivers from a sheet: [{name, iqamaId, role, locationId, language}]. Each
// row goes through the same checks as the form; every new account comes back
// with its temporary password, and a refused row says why.
function actionAdminImportUsers_(req, user) {
  requireAdmin_(user);
  var rows = Array.isArray(req.rows) ? req.rows : [];
  if (!rows.length || rows.length > 300) return { ok: false, error: rows.length ? 'too_many_rows' : 'invalid_input' };
  var created = 0, results = [];
  rows.forEach(function (r, i) {
    var res;
    try { res = actionAdminCreateUser_({ data: r || {} }, user); }
    catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
    if (res.ok) created++;
    results.push({ row: i, ok: !!res.ok, error: res.error || null, id: res.user ? res.user.id : null,
      code: res.user ? res.user.code : null, tempPassword: res.tempPassword || null });
  });
  fillTranslations_([].concat.apply([], rows.map(function (r) { return translatableOf_({ name: r && r.name }); })));
  logAudit_('admin_import_users', user.id, created + '/' + rows.length);
  return { ok: true, created: created, total: rows.length, results: results };
}

var RESET_TTL_MS_ = 3 * 86400000;
function actionAdminResetPassword_(req, user) {
  requireAdmin_(user);
  var target = getById_(SHEETS.USERS, req.id);
  if (!target) return { ok: false, error: 'not_found' };
  if (target.role === 'admin' && target.id !== user.id) return { ok: false, error: 'admin_protected' };
  if (!String(target.email || '').trim()) {
    // nothing to email: the admin reads the new password off the screen
    var t2 = readablePassword_(), s2 = randomSalt_();
    // like "forgot password" (security review 2026-10-04): the current one keeps
    // working, the temporary one lasts three days and is changed at first use
    target.resetSalt = s2; target.resetPass = hashPw_(t2, s2); target.resetExpires = Date.now() + RESET_TTL_MS_;
    bumpEpoch_(target);
    writeRow(SHEETS.USERS, target);
    logAudit_('admin_reset_password', user.id, target.id);
    return { ok: true, tempPassword: t2 };
  }
  // Someone who never accepted their invitation gets a fresh invitation,
  // not a temporary password that would skip the accept step.
  if (target.inviteStatus === 'invited') return actionAdminResendInvite_(req, user);
  var temp = randomPassword_();
  var salt = randomSalt_();
  // the emailed temporary sign-in expires and does not replace the current one
  target.resetSalt = salt;
  target.resetPass = hashPw_(temp, salt);
  target.resetExpires = Date.now() + RESET_TTL_MS_;
  bumpEpoch_(target);   // the person's sessions end
  writeRow(SHEETS.USERS, target);
  sendInvite_(target, temp);
  logAudit_('admin_reset_password', user.id, target.id);
  return { ok: true };
}

function sendInvite_(u, tempPassword) {
  var cfg = config_();
  var subject = (cfg.senderName || 'Best Gas Collections') + ' — بيانات الدخول / Login details';
  var body = [
    'مرحباً ' + u.name + ' / Hello ' + u.name,
    '',
    'البريد / Email: ' + u.email,
    'كلمة المرور المؤقتة / Temporary password: ' + tempPassword,
    '',
    'سيُطلب منك تغييرها عند أول دخول.',
    'You will be asked to change it on first login.'
  ].join('\n');
  var html = null;
  try { html = signInEmailHtml_(u, tempPassword); } catch (eH) { html = null; }
  try {
    sendMail_(u.email, subject, body, html, { always: true });
  } catch (e) {
    // email quota/misconfiguration must not block account creation
    logAudit_('invite_email_failed', u.id, String(e));
  }
}

// The sign-in details email (an admin reset, a forgotten password) in the shared frame (2026-10-25).
var SIGNIN_COPY_ = {
  en: { dir: 'ltr', subject: 'Your sign-in details', badge: 'Sign-in details', hi: 'Hello {name},', head: 'Here is your temporary password', lead: 'Sign in with it and the app will ask you to choose your own password straight away. It works for 3 days.', login: 'Sign in with', pw: 'Temporary password', button: 'Open the app and sign in', why: 'You receive this because sign-in details were issued for your account in Best Gas Cash Collection. If you did not expect this email, tell your administrator.', org: 'Best Gas Carrier Co.', app: 'Cash Collection', fallback: 'If the button does not open, copy this link into your browser:' },
  ar: { dir: 'rtl', subject: 'بيانات الدخول الخاصة بك', badge: 'بيانات الدخول', hi: 'مرحباً {name}،', head: 'هذه كلمة المرور المؤقتة', lead: 'سجّل الدخول بها وسيطلب منك النظام مباشرة اختيار كلمة مرورك الخاصة. صالحة لمدة 3 أيام.', login: 'الدخول باستخدام', pw: 'كلمة المرور المؤقتة', button: 'افتح النظام وسجّل الدخول', why: 'وصلتك هذه الرسالة لأن بيانات دخول صدرت لحسابك في نظام تحصيل النقدية. إن لم تكن تتوقع هذه الرسالة فأبلغ مسؤول النظام.', org: 'شركة الناقل الأفضل للغاز', app: 'تحصيل النقدية', fallback: 'إن لم يفتح الزر، انسخ هذا الرابط في المتصفح:' },
  ur: { dir: 'rtl', subject: 'آپ کی سائن ان تفصیلات', badge: 'سائن ان تفصیلات', hi: 'السلام علیکم {name}،', head: 'یہ آپ کا عارضی پاس ورڈ ہے', lead: 'اس سے سائن ان کریں، ایپ فوراً آپ سے اپنا پاس ورڈ منتخب کرنے کو کہے گی۔ یہ 3 دن تک کام کرتا ہے۔', login: 'سائن ان', pw: 'عارضی پاس ورڈ', button: 'ایپ کھولیں اور سائن ان کریں', why: 'آپ کو یہ پیغام اس لیے ملا کیونکہ بیسٹ گیس کیش کلیکشن میں آپ کے اکاؤنٹ کے لیے سائن ان تفصیلات جاری ہوئیں۔ اگر آپ کو اس پیغام کی توقع نہیں تھی تو اپنے ایڈمن کو بتائیں۔', org: 'بیسٹ گیس کیریئر کمپنی', app: 'کیش کلیکشن', fallback: 'اگر بٹن نہ کھلے تو یہ لنک براؤزر میں کاپی کریں:' }
};
function signInEmailHtml_(u, tempPassword) {
  var lang = userLang_(u), c = SIGNIN_COPY_[lang] || SIGNIN_COPY_.en, e = htmlEsc_, M = MAIL_, rtl = c.dir === 'rtl', F = mailFont_(rtl), D = ' dir="' + c.dir + '"', A = rtl ? 'right' : 'left';
  var link = DEFAULT_APP_URL;
  return mailOpen_(lang, c.dir, c.subject, c.head, 560) +
    mailBrand_(c.org, c.app, DEFAULT_APP_URL, rtl) +
    mailStatus_('info', c.badge, rtl) +
    '<tr><td class="m-px"' + D + ' style="padding:16px 30px 0;font-family:' + F + ';text-align:' + A + ';">' +
      '<div class="m-muted" style="font-size:14px;color:' + M.MUTED + ';">' + e(fill_(c.hi, { name: firstName_(u.name) })) + '</div>' +
      '<div class="m-ink m-h1" style="font-size:25px;font-weight:bold;line-height:1.35;color:' + M.INK + ';margin-top:6px;">' + e(c.head) + '</div>' +
      '<div class="m-body" style="font-size:15.5px;line-height:1.85;color:' + M.BODY + ';margin-top:8px;">' + e(c.lead) + '</div>' +
    '</td></tr>' +
    // the password on its own slip, large and easy to copy
    '<tr><td class="m-px" style="padding:22px 30px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + M.DEEP + '" style="background:' + M.DEEP + ';border-radius:20px;">' +
      '<tr><td align="center" style="padding:22px 18px 6px;font-family:' + F + ';color:#BFD0BC;font-size:13px;">' + e(c.login) + '</td></tr>' +
      '<tr><td align="center" dir="ltr" style="padding:0 18px;font-family:Arial,sans-serif;color:#ffffff;font-size:16px;font-weight:bold;word-break:break-all;">' + e(u.email || u.iqamaId || '') + '</td></tr>' +
      '<tr><td style="padding:16px 18px 0;"><div style="border-top:2px dashed #3E5A46;height:0;line-height:0;font-size:0;">&nbsp;</div></td></tr>' +
      '<tr><td align="center" style="padding:14px 18px 4px;font-family:' + F + ';color:#BFD0BC;font-size:13px;">' + e(c.pw) + '</td></tr>' +
      '<tr><td align="center" dir="ltr" style="padding:0 18px 22px;"><span class="m-amt" style="font-family:Consolas,Menlo,Arial,monospace;font-size:30px;font-weight:bold;color:' + M.GOLD + ';letter-spacing:1px;">' + e(tempPassword) + '</span></td></tr>' +
    '</table></td></tr>' +
    '<tr><td class="m-px" style="padding:24px 30px 0;">' + mailButton_(c.button, link, rtl) + '</td></tr>' +
    mailClose_({ rtl: rtl, link: link, fallback: c.fallback, why: c.why, foot: c.org + ' · ' + c.app + ' · ' + new Date().getFullYear(), width: 560 });
}

// ---------- Generic hierarchy CRUD (location / store / car / pos / cluster) ----------

// Structural conflict-of-interest guards: the same person may never hold
// two roles that would let them approve their own handoff (see also the
// runtime checks in Collection.gs at handoff-creation and confirm time).
// The picker offers only the right role, but the picker is the client's
// word for it; this is the server's.
function userHasRole_(userId, role) {
  var u = getById_(SHEETS.USERS, userId);
  if (!u || u.active === false) return false;
  // An admin may stand in for any position while the org is being set up or
  // while somebody is away; the conflict-of-interest checks still apply to
  // them exactly as they do to anyone else.
  return u.role === role || u.role === 'admin';
}

// A delivery fee and a driver commission per unit of each product, for a
// credit customer or a sales channel: products that exist, never negative.
function perUnitRatesError_(d) {
  var perUnit = ['deliveryFees', 'commissions'];
  for (var mi = 0; mi < perUnit.length; mi++) {
    var map = d[perUnit[mi]];
    if (map == null) continue;
    if (typeof map !== 'object' || Array.isArray(map)) return 'invalid_input';
    var pk = safeOwnKeys_(map);
    if (pk.length > 300) return 'invalid_input';
    for (var pi = 0; pi < pk.length; pi++) {
      var pv = map[pk[pi]];
      if (pv === '' || pv == null) { delete map[pk[pi]]; continue; }
      if (!getById_(SHEETS.PRODUCTS, pk[pi])) return 'invalid_product';
      if (!isFinite(Number(pv)) || Number(pv) < 0) return 'invalid_amount';
      map[pk[pi]] = Math.round(Number(pv) * 100) / 100;
    }
  }
  return null;
}

function validateEntity_(kind, d) {
  if (kind === 'customer') {
    if (!String(d.name || '').trim()) return 'name_required';
    if (customerDuplicateOf_(d.name, d.id)) return 'duplicate_customer';
    // what a tax invoice needs of the buyer (2026-10-06): a Saudi VAT number is 15 digits
    // starting and ending with 3, a commercial registration 10 digits; both optional
    if (d.vatNumber != null && String(d.vatNumber).trim() !== '' && !saVatOk_(String(d.vatNumber).trim())) return 'invalid_vat_number';
    if (d.crNumber != null && String(d.crNumber).trim() !== '' && !saCrOk_(String(d.crNumber).trim())) return 'invalid_cr_number';
    if (d.postalCode != null && String(d.postalCode).trim() !== '' && !/^\d{5}$/.test(String(d.postalCode).trim())) return 'invalid_postal_code';
    // the contract profile (Contracts.gs): unified national number 10 digits starting with 7, a credit limit never negative
    if (d.unifiedNo != null && String(d.unifiedNo).trim() !== '' && !saUnifiedOk_(String(d.unifiedNo).trim())) return 'invalid_unified_number';
    if (d.creditLimit != null && d.creditLimit !== '' && !(isFinite(Number(d.creditLimit)) && Number(d.creditLimit) >= 0)) return 'invalid_amount';
    // the customer's delivery fee per unit, product by product; it is added
    // to their credit lines on its own (special prices were dropped 2026-09-29)
    // and the driver's commission per unit (2026-09-29)
    return perUnitRatesError_(d);
  }
  if (kind === 'channel') {
    if (!String(d.name || '').trim()) return 'name_required';
    return perUnitRatesError_(d);
  }
  if (kind === 'city') {
    if (!String(d.name || '').trim()) return 'name_required';
    if (cityDuplicateOf_(d.name, d.id)) return 'duplicate_city';
    // the accountant who confirms the deposits of this city's branches (2026-12-09, the owner): finance team only
    if (d.accountantUserId) {
      var acc = getById_(SHEETS.USERS, String(d.accountantUserId));
      if (!acc) return 'not_found';
      if (acc.active === false) return 'inactive_user';
      if (DEP_CONFIRM_ROLES_.indexOf(acc.role) < 0) return 'wrong_role';
    }
    return null;
  }
  if (kind === 'location') {
    if (!d.city) return 'city_required';
    if (!d.name) return 'name_required';
    // a map position is both numbers, in range, or neither
    var hasLat = d.lat != null && d.lat !== '', hasLng = d.lng != null && d.lng !== '';
    if (hasLat || hasLng) {
      var la = Number(d.lat), ln = Number(d.lng);
      if (!hasLat || !hasLng || !isFinite(la) || !isFinite(ln) || la < -90 || la > 90 || ln < -180 || ln > 180) return 'invalid_coordinates';
    }
    // Every branch hands its cash to one collector: its own, or (a branch
    // saved before collectors moved to branches) its area's.
    var locCluster = d.clusterId ? getById_(SHEETS.CLUSTERS, d.clusterId) : null;
    if (d.clusterId && !locCluster) return 'invalid_cluster';
    if (!d.collectorUserId && !(locCluster && locCluster.collectorUserId)) return 'collector_required';
    if (d.collectorUserId) {
      if (!userHasRole_(d.collectorUserId, 'collector')) return 'wrong_role';
      if (locCluster && locCluster.clusterManagerUserId === d.collectorUserId) return 'conflict_of_interest';
      // one person, one area: a collector's branches all sit in one area,
      // A collector may serve branches in any number of areas (changed
      // 2026-09-29: one collector can cover every area). Nobody collects
      // while managing an area, though.
      var manages = readSheet(SHEETS.CLUSTERS).some(function (c) { return c.clusterManagerUserId === d.collectorUserId; });
      if (manages) return 'user_in_other_area';
    }
  } else if (kind === 'store') {
    if (!d.locationId) return 'branch_required';
    if (!d.name) return 'name_required';
    // A branch with no manager has nobody to hand its cash to.
    if (!d.storeManagerUserId) return 'manager_required';
    var loc = getById_(SHEETS.LOCATIONS, d.locationId);
    if (!loc) return 'invalid_location';
    if (d.storeManagerUserId && loc.clusterId) {
      var storeCluster = getById_(SHEETS.CLUSTERS, loc.clusterId);
      if (storeCluster && (d.storeManagerUserId === storeCluster.clusterManagerUserId || d.storeManagerUserId === branchCollector_(d.locationId))) {
        return 'conflict_of_interest';
      }
    }
    if (!userHasRole_(d.storeManagerUserId, 'store_manager')) return 'wrong_role';
  } else if (kind === 'car') {
    if (!d.locationId) return 'branch_required';
    if (!d.label) return 'label_required';
    // a truck or a car standing idle takes no daily entry (sells: false) and may be without a driver
    if (!d.driverUserId && d.sells !== false) return 'driver_required';
    if (d.driverUserId && !userHasRole_(d.driverUserId, 'driver')) return 'wrong_role';
    if (!getById_(SHEETS.LOCATIONS, d.locationId)) return 'invalid_location';
  } else if (kind === 'pos') {
    if (!d.ownerType || !d.ownerId) return 'owner_required';
    if (!d.label) return 'label_required';
    // Somebody carries every machine, and their name is who the cash on it
    // is traced to.
    // a user account, or (for the many cashiers without one) a name and iqama
    if (!d.assignedUserId && !String(d.holderName || '').trim()) return 'holder_required';
    // the person carrying the machine: a driver, a branch worker or the branch manager
    if (d.assignedUserId && !userHasRole_(d.assignedUserId, 'driver') && !userHasRole_(d.assignedUserId, 'branch_worker') && !userHasRole_(d.assignedUserId, 'store_manager')) return 'wrong_role';
    if (d.ownerType !== 'store' && d.ownerType !== 'car') return 'invalid_owner_type';
    var ownerSheet = d.ownerType === 'store' ? SHEETS.STORES : SHEETS.CARS;
    if (!getById_(ownerSheet, d.ownerId)) return 'invalid_owner';
  } else if (kind === 'cluster') {
    if (!d.name) return 'name_required';
    // An area needs its manager. Collectors belong to its branches now; a
    // collector still set on the area (saved before that change) keeps
    // serving the branches that have none of their own.
    if (!d.clusterManagerUserId) return 'manager_required';
    if (d.collectorUserId && d.clusterManagerUserId === d.collectorUserId) {
      return 'conflict_of_interest';
    }
    if (!userHasRole_(d.clusterManagerUserId, 'cluster_manager')) return 'wrong_role';
    if (d.collectorUserId && !userHasRole_(d.collectorUserId, 'collector')) return 'wrong_role';
    // An area manager may run several areas (2026-10-06) and collects for none.
    // A collector may serve any number of areas (changed 2026-09-29).
    var taken = readSheet(SHEETS.CLUSTERS).some(function (c) {
      // a manager may run several areas since 2026-10-06 (he switches between them); he is still never a collector
      return c.id !== d.id && (c.clusterManagerUserId === d.collectorUserId ||
        (c.collectorUserId && c.collectorUserId === d.clusterManagerUserId));
    }) || readSheet(SHEETS.LOCATIONS).some(function (l) {
      return l.collectorUserId && l.collectorUserId === d.clusterManagerUserId;
    });
    if (taken) return 'user_in_other_area';
  } else if (kind === 'zone') {
    if (!d.city) return 'city_required';
    if (!d.name) return 'name_required';
  } else if (kind === 'product') {
    if (!d.name) return 'name_required';
    // A fixed price is only meaningful if there is a price: unitPrice is
    // optional, but locking one that was never set would leave the entry
    // form with a read-only empty box nobody can fill.
    if (d.unitPrice != null && d.unitPrice !== '' && !(Number(d.unitPrice) >= 0)) return 'invalid_price';
    if (d.priceLocked && !(Number(d.unitPrice) > 0)) return 'price_needed';
    // what one unit of an inventory item costs the company, for stock value
    if (d.unitCost != null && d.unitCost !== '' && !(isFinite(Number(d.unitCost)) && Number(d.unitCost) >= 0)) return 'invalid_cost';
    // an item is kept in stock (goods) or is a service; nothing else
    if (d.type != null && d.type !== '' && d.type !== 'goods' && d.type !== 'services') return 'invalid_type';
    // Cylinders (2026-09-30): a cylinder item keeps full and empty counts; a
    // product may draw its stock from one (the iron empty-cylinder sale draws
    // from the iron exchange), one level only, with its effect on the counts.
    // before the setup a product takes exactly what it always took: no unit effect, no inventory item
    var liveSI = stockItemsLive_();
    if (d.stockEffect != null && d.stockEffect !== '' && (liveSI || (d.id && getById_(SHEETS.PRODUCTS, d.id) && getById_(SHEETS.PRODUCTS, d.id).stockEffect === d.stockEffect) ? ['exchange', 'sell_empty', 'sell_full', 'unit'] : ['exchange', 'sell_empty', 'sell_full']).indexOf(d.stockEffect) < 0) return 'invalid_stock_link';
    // (a confirm that stopped half-way may have linked it already: what is stored is kept)
    var stored = !liveSI && d.id ? getById_(SHEETS.PRODUCTS, d.id) : null;
    function keeps(k) { return stored && String(stored[k] || '') === String(d[k] || ''); }
    if (!liveSI && ((d.stockItemId && !keeps('stockItemId')) || (d.returnItemId && !keeps('returnItemId')))) return 'invalid_stock_link';
    // Inventory items (LPG Task 1b): a sales item names the item it moves and
    // how; a cylinder item is exchanged or sold empty or full, a unit item
    // sold in units, a service moves nothing. An exchange may take back
    // another cylinder item's empty (empty iron in, full fiber out).
    var si = d.stockItemId ? getById_(SHEETS.STOCK_ITEMS, d.stockItemId) : null;
    if (d.stockItemId) {
      if (!si || d.type === 'services') return 'invalid_stock_link';
      if (si.kind === 'cylinder' ? ['exchange', 'sell_empty', 'sell_full'].indexOf(d.stockEffect) < 0 : d.stockEffect !== 'unit') return 'invalid_stock_link';
    }
    if (d.returnItemId) {
      var rb = getById_(SHEETS.STOCK_ITEMS, d.returnItemId);
      if (!rb || rb.kind !== 'cylinder' || !si || si.kind !== 'cylinder' || d.stockEffect !== 'exchange') return 'invalid_return_link';
    }
    // the old way a product held stock (before the inventory items are set up)
    if (liveSI) return null;
    if (d.stockOf) {
      if (d.cylinder || d.stockOf === d.id) return 'invalid_stock_link';
      var anchor = getById_(SHEETS.PRODUCTS, d.stockOf);
      if (!anchor || anchor.stockOf || anchor.type === 'services') return 'invalid_stock_link';
      if (d.id && readSheet(SHEETS.PRODUCTS).some(function (p) { return p.stockOf === d.id && p.id !== d.id; })) return 'invalid_stock_link';
    }
    // LPG (2026-10-05): an exchange may take back another cylinder type than the one it
    // sends out (empty iron in, full fiber out); a box holds a whole number of cylinders
    if (d.returnOf) {
      var back = getById_(SHEETS.PRODUCTS, d.returnOf);
      if (!back || back.active === false || !back.cylinder || !d.stockOf || (d.stockEffect || 'exchange') !== 'exchange') return 'invalid_return_link';
    }
    if (d.boxSize != null && d.boxSize !== '') {
      var bx = Number(d.boxSize);
      if (!d.cylinder || !(isFinite(bx) && bx === Math.floor(bx) && bx >= 1 && bx <= 1000)) return 'invalid_box_size';
    }
  } else if (kind === 'stock_item') {
    // what a branch holds and counts: a cylinder (full and empty, a box size,
    // the gas and the cylinder priced apart) or a unit item
    if (!String(d.name || '').trim()) return 'name_required';
    if (d.kind !== 'cylinder' && d.kind !== 'unit') return 'invalid_stock_kind';
    var cf = ['gasCost', 'cylinderCost', 'unitCost'];
    for (var ci = 0; ci < cf.length; ci++) {
      var cv = d[cf[ci]];
      if (cv != null && cv !== '' && !(isFinite(Number(cv)) && Number(cv) >= 0 && Number(cv) <= COST_MAX_AMOUNT_)) return 'invalid_cost';
    }
    if (d.boxSize != null && d.boxSize !== '') {
      var sbx = Number(d.boxSize);
      if (d.kind !== 'cylinder' || !(isFinite(sbx) && sbx === Math.floor(sbx) && sbx >= 1 && sbx <= 1000)) return 'invalid_box_size';
    }
    // kg of gas in one filled cylinder, so gas can be read in kg as well as in charges
    if (d.fillKg != null && d.fillKg !== '') {
      var fk = Number(d.fillKg);
      if (d.kind !== 'cylinder' || !(isFinite(fk) && fk > 0 && fk <= 100)) return 'invalid_fill_kg';
    }
  } else if (kind === 'income_item' || kind === 'expense_item') {
    if (!d.name) return 'name_required';
  } else if (kind === 'cost_type') {
    // the catalogue of costs (Costing.gs): what it is called, the family it
    // reports under, and whether it moves with activity
    if (!String(d.name || '').trim()) return 'name_required';
    if (COST_GROUPS_.indexOf(d.group) < 0) return 'group_required';
    if (d.nature != null && d.nature !== '' && d.nature !== 'fixed' && d.nature !== 'variable') return 'invalid_input';
  } else {
    return 'invalid_kind';
  }
  return null;
}

// Changing who stands on a link, or where a store/car/POS/branch belongs,
// is refused while cash or an approval is still in motion there: the open
// handoff would point at the wrong person, or the cash would be stranded.
// Cash or approvals in motion for one person within one area: entries they
// wrote at its branches not yet handed over, the area's handovers from or to
// them still open or held, and its bulk batches they sent awaiting the deputy.
function areaPersonBusy_(clusterId, userId) {
  if (!userId) return false;
  var locIds = readSheet(SHEETS.LOCATIONS).filter(function (l) { return l.clusterId === clusterId; }).map(function (l) { return l.id; });
  if (readSheet(SHEETS.ENTRIES).some(function (e) {
    return e.enteredBy === userId && !e.consumedBy && !e.voided && locIds.indexOf(e.locationId) >= 0;
  })) return true;
  if (readSheet(SHEETS.HANDOFFS).some(function (h) {
    if (h.clusterId !== clusterId || (h.fromUserId !== userId && h.toUserId !== userId)) return false;
    if (h.status === 'pending' || h.status === 'pending_deputy' || h.status === 'disputed') return true;
    return h.status === 'confirmed' && h.toUserId === userId && !h.consumedBy;
  })) return true;
  return readSheet(SHEETS.AREA_BULK_BATCHES).some(function (b) {
    return b.clusterId === clusterId && b.uploadedBy === userId && b.status === 'pending_deputy';
  });
}

// What keeps someone on an area, for the refusal to name it: open entries, handovers
// open or held and not passed on, area uploads waiting for the deputy (2026-10-07)
function areaHeldSummary_(clusterId, userId) {
  var out = { entries: 0, entriesAmount: 0, handoffs: 0, handoffsAmount: 0, batches: 0 };
  var locIds = readSheet(SHEETS.LOCATIONS).filter(function (l) { return l.clusterId === clusterId; }).map(function (l) { return l.id; });
  readSheet(SHEETS.ENTRIES).forEach(function (e) {
    if (e.enteredBy === userId && !e.consumedBy && !e.voided && locIds.indexOf(e.locationId) >= 0) { out.entries++; out.entriesAmount += Number(e.cashSales || 0) + Number(e.otherCash || 0); }
  });
  readSheet(SHEETS.HANDOFFS).forEach(function (h) {
    if (h.clusterId !== clusterId || (h.fromUserId !== userId && h.toUserId !== userId)) return;
    var open = h.status === 'pending' || h.status === 'pending_deputy' || h.status === 'disputed' || (h.status === 'confirmed' && h.toUserId === userId && !h.consumedBy);
    if (open) { out.handoffs++; out.handoffsAmount += Number(h.amount || 0); }
  });
  out.batches = readSheet(SHEETS.AREA_BULK_BATCHES).filter(function (b) { return b.clusterId === clusterId && b.uploadedBy === userId && b.status === 'pending_deputy'; }).length;
  out.entriesAmount = Math.round(out.entriesAmount * 100) / 100; out.handoffsAmount = Math.round(out.handoffsAmount * 100) / 100;
  return out;
}

// A branch's new collector takes the area manager's requests the deputy has not
// let through yet: no cash has moved on them. A request already pending is the
// old collector's to receive (2026-10-11).
function moveWaitingRequests_(locationId, fromUserId, toUserId, byUserId) {
  readSheet(SHEETS.HANDOFFS).forEach(function (h) {
    if (h.kind !== 'cluster_to_collector' || h.locationId !== locationId || h.toUserId !== fromUserId || h.status !== 'pending_deputy') return;
    h.toUserId = toUserId; h.collectorChangedFrom = fromUserId; h.collectorChangedAt = new Date().toISOString();
    writeRow(SHEETS.HANDOFFS, h);
    logAudit_('handoff_collector_changed', byUserId, h.id + ' ' + fromUserId + ' > ' + toUserId);
  });
}

// A collector who left with requests still waiting for him (2026-12-14, the owner: Hail 69 requests, Hafr Al-Batin
// 81, all through the deputy, never received). The admin moves every waiting request (pending, or still with the
// deputy) to another collector, with a reason. The deputy's approval stays; the new collector receives each one as
// usual, with the amount he really got. A request whose sender or maker is the new collector stays (conflict of
// interest). dryRun answers how many and how much, and writes nothing.
function actionAdminMoveCollectorRequests_(req, user) {
  requireAdmin_(user);
  var fromId = String(req.fromUserId || ''), toId = String(req.toUserId || '');
  var from = fromId ? getById_(SHEETS.USERS, fromId) : null;
  if (!from) return { ok: false, error: 'not_found' };
  var H = readSheet(SHEETS.HANDOFFS);
  var waiting = H.filter(function (h) { return (h.kind === 'cluster_to_collector' || h.kind === 'collector_to_collector') && h.toUserId === fromId && (h.status === 'pending' || h.status === 'pending_deputy'); });
  var sum = function (list) { return Math.round(list.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0) * 100) / 100; };
  if (req.dryRun) return { ok: true, count: waiting.length, amount: sum(waiting), disputed: H.filter(function (h) { return h.toUserId === fromId && h.status === 'disputed' && (h.kind === 'cluster_to_collector' || h.kind === 'collector_to_collector'); }).length };
  if (!waiting.length) return { ok: false, error: 'nothing_waiting' };
  var to = toId ? getById_(SHEETS.USERS, toId) : null;
  if (!to || to.active === false) return { ok: false, error: 'not_found' };
  if (toId === fromId) return { ok: false, error: 'invalid_input' };
  if (to.role !== 'collector') return { ok: false, error: 'wrong_role' };
  var reason = String(req.reason == null ? '' : req.reason).trim();
  if (!reason || reason.length > 300) return { ok: false, error: 'move_reason_required' };
  var at = new Date().toISOString(), moved = [], skipped = [];
  waiting.forEach(function (h) {
    if (h.fromUserId === toId || h.createdBy === toId) { skipped.push(h.id); return; }
    h.toUserId = toId; h.collectorChangedFrom = fromId; h.collectorChangedAt = at; h.collectorChangedBy = user.id; h.collectorChangeReason = reason.slice(0, 300);
    moved.push(h);
  });
  if (moved.length) writeRows_(SHEETS.HANDOFFS, moved);
  moved.forEach(function (h) { try { logAudit_('handoff_collector_changed', user.id, h.id + ' ' + fromId + ' > ' + toId); } catch (e) {} });
  try { logAudit_('collector_requests_moved', user.id, moved.length + ' requests, ' + sum(moved) + ' SAR, ' + fromId + ' > ' + toId + ': ' + reason.slice(0, 300)); } catch (e2) {}
  // one mail, not one per request: the first one still with him to receive opens his list
  var first = moved.filter(function (h) { return h.status === 'pending'; })[0];
  if (first) { try { notifyPending_(first); } catch (e3) { console.error('move mail: ' + e3); } }
  return { ok: true, moved: moved.length, amount: sum(moved), skipped: skipped.length };
}

// A branch's handovers to its collector still open, or received and not yet banked.
function branchCollectorBusy_(locationId, userId) {
  if (!userId) return false;
  return readSheet(SHEETS.HANDOFFS).some(function (h) {
    if (h.kind !== 'cluster_to_collector' || h.locationId !== locationId || h.toUserId !== userId) return false;
    return h.status === 'pending' || h.status === 'pending_deputy' || h.status === 'disputed' || (h.status === 'confirmed' && !h.consumedBy);
  });
}

function inFlightError_(kind, before, after) {
  function changed(k) { return String(before[k] || '') !== String(after[k] || ''); }
  var people = { store: ['storeManagerUserId'], car: ['driverUserId'], pos: ['assignedUserId'], cluster: ['clusterManagerUserId', 'collectorUserId'] }[kind] || [];
  for (var i = 0; i < people.length; i++) {
    if (!changed(people[i])) continue;
    // An area's people are judged on that area alone: someone still on a
    // second area (rows saved before one-person-one-area) may hold cash
    // there without that blocking a change here.
    var busy = kind === 'cluster' ? areaPersonBusy_(before.id, before[people[i]]) : personBusy_(before[people[i]]);
    if (busy) { exec_().holdsCash = { userId: before[people[i]], held: kind === 'cluster' ? areaHeldSummary_(before.id, before[people[i]]) : null }; return 'person_holds_cash'; }
  }
  if (kind === 'location' && changed('clusterId') && placeBusy_('location', before.id)) return 'cash_in_flight';
  // A branch's collector may be changed at any time (2026-10-11): what the old
  // one received stays his until he hands it to another collector or banks it,
  // and a request already through the deputy stays addressed to him (saveEntity_
  // moves only the requests still waiting for the deputy to the new one).
  if ((kind === 'store' || kind === 'car') && changed('locationId') && placeBusy_(kind, before.id)) return 'cash_in_flight';
  if (kind === 'pos' && (changed('ownerId') || changed('ownerType')) && placeBusy_('pos', before.id)) return 'cash_in_flight';
  return null;
}

function actionAdminSaveEntity_(req, user) {
  var mdSheet = typeof req.kind === 'string' && hasOwn_(ENTITY_SHEET, req.kind) ? ENTITY_SHEET[req.kind] : null;
  var mdOld = mdSheet && typeof req.id === 'string' && req.id ? getById_(mdSheet, req.id) : null;
  requireMd_(user, mdOld ? 'md_edit' : 'md_add');
  var mdCost = mdCostError_(user, req.kind, mdOld, req.data);
  if (mdCost) return { ok: false, error: mdCost };
  // the duplicate check and the new number must see the same file: hold the
  // lock from the check to the write (writeRow releases it)
  var lock = scriptLock_();
  lock.waitLock(30000);
  var res;
  try { freshenExec_(); res = saveEntity_({ kind: req.kind, id: req.id, data: req.data, noTranslate: true, relinkReason: req.relinkReason }, user); } finally { try { lock.releaseLock(); } catch (e) {} }
  // the translation call is slow; nothing else should wait on it
  if (res && res.ok) fillTranslations_(translatableOf_(res.entity));
  return res;
}

// Master data from an Excel sheet: each row goes through saveEntity_, the
// same checks and numbering as the form, under the lock one row at a time.
// A row with an id updates that record. The client resolves names and
// numbers to ids and shows every row's problem before sending.
function actionAdminImportEntities_(req, user) {
  requireMd_(user, 'md_view');
  if (!hasOwn_(ENTITY_SHEET, req.kind)) return { ok: false, error: 'invalid_kind' };
  var rows = Array.isArray(req.rows) ? req.rows : [];
  if (!rows.length) return { ok: false, error: 'invalid_input' };
  if (rows.length > 300) return { ok: false, error: 'too_many_rows' };
  var results = [], created = 0, updated = 0, saved = [];
  rows.forEach(function (r, i) {
    r = r || {};
    var lock = scriptLock_();
    lock.waitLock(30000);
    var res;
    try {
      freshenExec_();
      // each row is checked as what it is: a row with an id changes that record, one without adds
      var old = r.id ? getById_(ENTITY_SHEET[req.kind], r.id) : null;
      if (user.role !== 'admin' && !can_(user, old ? 'md_edit' : 'md_add')) res = { ok: false, error: 'forbidden' };
      else {
        var ce = mdCostError_(user, req.kind, old, r.data || {});
        res = ce ? { ok: false, error: ce } : saveEntity_({ kind: req.kind, id: r.id || null, data: r.data || {}, noTranslate: true }, user);
      }
    }
    catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
    finally { try { lock.releaseLock(); } catch (e2) {} }
    if (res.ok) { if (r.id) updated++; else created++; saved.push(res.entity); }
    results.push({ row: i, ok: !!res.ok, error: res.error || null, id: res.entity ? res.entity.id : null, code: res.entity ? (res.entity.code || null) : (res.code || null) });
  });
  // the whole file's new names go to Google Translate together, not row by row
  fillTranslations_([].concat.apply([], saved.map(translatableOf_)));
  logAudit_('admin_import_' + req.kind, user.id, (created + updated) + '/' + rows.length);
  return { ok: true, created: created, updated: updated, total: rows.length, results: results };
}

// An inventory item's fields made plain: numbers as numbers, and only the
// fields its kind has (a unit item has no gas, cylinder or box; a cylinder no unit cost).
function stockItemClean_(src) {
  var d = {};
  safeOwnKeys_(src || {}).forEach(function (k) { d[k] = src[k]; });
  d.name = String(d.name == null ? '' : d.name).replace(/\s+/g, ' ').trim();
  ['boxSize', 'gasCost', 'cylinderCost', 'unitCost', 'fillKg'].forEach(function (k) {
    if (d[k] == null || d[k] === '') { d[k] = ''; return; }
    var n = Number(d[k]);
    if (isFinite(n)) d[k] = n;
  });
  if (d.kind === 'unit') { d.boxSize = ''; d.gasCost = ''; d.cylinderCost = ''; d.fillKg = ''; }
  else if (d.kind === 'cylinder') d.unitCost = '';
  return d;
}
// a sales item with sales in units, or stock counted on it before the inventory items
function productHasStockHistory_(id) {
  return readSheet(SHEETS.ENTRIES).some(function (e) { return !e.voided && e.productId === id && Number(e.qty || 0) > 0; }) ||
    readSheet(SHEETS.INV_MOVES).some(function (m) { return !m.voided && m.productId === id && !m.stockItemId; });
}
// an inventory item with movements (old ones on its sales items too) or sales items on it
function stockItemInUse_(id) {
  var linked = Object.create(null), any = false;
  readSheet(SHEETS.PRODUCTS).forEach(function (p) { if (p.stockItemId === id || p.returnItemId === id) { linked[p.id] = true; any = true; } });
  return any || readSheet(SHEETS.INV_MOVES).some(function (m) { return !m.voided && (m.stockItemId === id || (!m.stockItemId && linked[m.productId])); });
}

function saveEntity_(req, user) {
  var kind = req.kind;
  var sheetName = hasOwn_(ENTITY_SHEET, kind) ? ENTITY_SHEET[kind] : null;
  if (!sheetName) return { ok: false, error: 'invalid_kind' };
  var d = req.data || {};
  // a record's number is the system's, never the form's
  // (nor its id or stamps: a form id would overwrite another record, 2026-10-04 review)
  var dc = {}; safeOwnKeys_(d).forEach(function (k2) { if (['code', 'id', 'createdAt', 'updatedAt'].indexOf(k2) < 0) dc[k2] = d[k2]; }); d = dc;
  // a customer joins or leaves a company only through setCustomerBranches (CustomerCompanies.gs)
  if (kind === 'customer') { delete d.companyId; delete d.branchName; }
  if (kind === 'location' && d.lat != null && d.lat !== '' && d.lng != null && d.lng !== '') { d.lat = Number(d.lat); d.lng = Number(d.lng); }

  var obj = req.id ? getById_(sheetName, req.id) : null;
  if (req.id && !obj) return { ok: false, error: 'not_found' };
  // createdAt (2026-11-25): a branch added today is not named for having no entries yesterday
  if (!obj) obj = { id: Utilities.getUuid(), active: true, createdAt: new Date().toISOString() };

  // Validate the merged result, not the raw patch — a partial update (e.g.
  // just toggling `active`) must not fail validation for omitting fields
  // it never intended to touch. writeRow only persists on success, so a
  // failed validation here never partially applies. safeOwnKeys_ (not a
  // bare hasOwnProperty loop) keeps a client-supplied "__proto__" key from
  // reassigning obj's/merged's actual prototype — see Code.gs.
  var merged = {};
  safeOwnKeys_(obj).forEach(function (k0) { merged[k0] = obj[k0]; });
  safeOwnKeys_(d).forEach(function (k1) { merged[k1] = d[k1]; });
  // a returned cylinder type means nothing once the product stops drawing from a stock item (or stops
  // being an exchange without the form naming one), and a box size nothing once it is no cylinder
  if (kind === 'product' && merged.returnOf && (!merged.stockOf || (!d.returnOf && (merged.stockEffect || 'exchange') !== 'exchange'))) { merged.returnOf = ''; d.returnOf = ''; }
  if (kind === 'product' && !merged.cylinder && merged.boxSize != null && merged.boxSize !== '') { merged.boxSize = ''; d.boxSize = ''; }
  function setBoth(k, v) { merged[k] = v; d[k] = v; }
  var stockBefore = kind === 'stock_item' && req.id ? JSON.parse(JSON.stringify(obj)) : null;
  if (kind === 'product' && stockItemsLive_()) {
    // the old stock fields leave the sales item once inventory items exist: kept on
    // the rows saved before, never taken from a form
    ['cylinder', 'stockName', 'emptyCost', 'stockOf', 'returnOf', 'boxSize'].forEach(function (k) { if (hasOwn_(d, k)) { delete d[k]; merged[k] = obj[k]; } });
    if (merged.type === 'services') {
      // a service moves no stock (one sent with a link is refused below)
      if (!(hasOwn_(d, 'stockItemId') && d.stockItemId)) { setBoth('stockItemId', ''); setBoth('stockEffect', ''); setBoth('returnItemId', ''); }
    } else if (!merged.stockItemId) {
      // no inventory item: nothing hangs on it
      if (merged.stockEffect) setBoth('stockEffect', '');
      if (merged.returnItemId) setBoth('returnItemId', '');
    } else {
      var lnk = getById_(SHEETS.STOCK_ITEMS, merged.stockItemId);
      if (lnk && (merged.stockEffect == null || merged.stockEffect === '')) setBoth('stockEffect', lnk.kind === 'cylinder' ? 'exchange' : 'unit');
      // an item taken back means nothing once the sales item stops being an exchange
      if (merged.returnItemId && !hasOwn_(d, 'returnItemId') && merged.stockEffect !== 'exchange') setBoth('returnItemId', '');
    }
  }
  if (kind === 'stock_item') {
    // the system's own fields are never the form's
    ['since', 'fromSetup', 'setupKey'].forEach(function (k) { if (hasOwn_(d, k)) { delete d[k]; merged[k] = obj[k]; } });
    var cleaned = stockItemClean_(merged);
    ['kind', 'boxSize', 'gasCost', 'cylinderCost', 'unitCost', 'fillKg'].forEach(function (k) { if (cleaned[k] !== obj[k] || hasOwn_(d, k)) setBoth(k, cleaned[k]); });
    if (!obj.since) setBoth('since', todayRiyadh_());
  }
  var err = validateEntity_(kind, merged);
  if (err === 'duplicate_customer') return { ok: false, error: err, code: customerDuplicateOf_(merged.name, merged.id).code };
  if (err) return { ok: false, error: err };
  if (req.id) {
    // after the setup a sales item with sales or old counts keeps its stock link: changing it
    // would move every past figure. A wrong link is fixed with a new sales item (and this
    // one deactivated) or a dated count (fix round 1, 2026-10-05).
    // One exception (the owner, 2026-11-04): a sales item that was never linked to stock, whose sales
    // should have moved it all along, is linked by an admin with a reason; its sales then count from
    // the opening on. An existing link is never changed this way.
    var relink = kind === 'product' && obj.type !== 'services' && !obj.stockItemId && !!merged.stockItemId && user.role === 'admin' && String(req.relinkReason || '').trim();
    if (kind === 'product' && stockItemsLive_() && ['stockItemId', 'stockEffect', 'returnItemId'].some(function (k) { return String(merged[k] || '') !== String(obj[k] || ''); }) && productHasStockHistory_(obj.id) && !relink) return { ok: false, error: 'stock_link_locked' };
    // written once the save is on file, below
    var relinkNote = relink && productHasStockHistory_(obj.id) ? obj.id + ' -> ' + merged.stockItemId + ' ' + (merged.stockEffect || '') + ': ' + String(req.relinkReason).trim().slice(0, 300) : '';
    // an item with stock movements stays an inventory item, or its history would vanish
    if (kind === 'product' && merged.type === 'services' && obj.type !== 'services' && invHasMoves_(obj.id)) return { ok: false, error: 'has_stock' };
    // full and empty counts would lose their meaning
    if (kind === 'product' && !!merged.cylinder !== !!obj.cylinder && invHasMoves_(obj.id)) return { ok: false, error: 'has_stock' };
    // an inventory item with movements or sales items keeps its kind (full and empty would lose their meaning)
    if (kind === 'stock_item' && merged.kind !== obj.kind && stockItemInUse_(obj.id)) return { ok: false, error: 'has_stock' };
    // a car or machine changed by a form or an import passes the same checks as a transfer (2027-01-02)
    var moveErr = (kind === 'car' || kind === 'pos') ? trFormError_(kind, obj, merged, user) : null;
    if (moveErr) return moveErr;
    var flightErr = inFlightError_(kind, obj, merged);
    if (flightErr) { var hc = exec_().holdsCash || {}; return { ok: false, error: flightErr, holderId: hc.userId || null, held: hc.held || null }; }
  }

  // a product's unit cost before this save (null for a new product), so the
  // sales already made keep the cost they were sold at (noteProductCost_)
  var costBefore = kind === 'product' && req.id ? Number(obj.unitCost || 0) : null;
  // prices, fees and commissions before the save, for their history
  var rateBefore = hasOwn_(RATE_FIELDS_, kind) ? (req.id ? JSON.parse(JSON.stringify(obj)) : {}) : null;
  // the branch's collector before the save, to move its waiting requests
  var colBefore = kind === 'location' && req.id ? (obj.collectorUserId || branchCollector_(obj.id) || null) : null;
  var carWas = kind === 'car' && req.id ? { driverUserId: obj.driverUserId, locationId: obj.locationId, trail: obj.trail } : null;
  var posWas = kind === 'pos' && req.id ? { ownerType: obj.ownerType, ownerId: obj.ownerId, assignedUserId: obj.assignedUserId, holderName: obj.holderName, holderIqama: obj.holderIqama, trail: obj.trail } : null;
  if (kind === 'car' || kind === 'pos') delete d.trail;
  safeOwnKeys_(d).forEach(function (k) { obj[k] = d[k]; });
  if (kind === 'car') { var trail = carTrail_(carWas, obj); if (trail) obj.trail = trail; }
  if (kind === 'pos') { var ptrail = posTrail_(posWas, obj); if (ptrail) obj.trail = ptrail; }
  if (obj.active === undefined) obj.active = true;
  if ((kind === 'customer' || kind === 'city') && obj.name) obj.name = String(obj.name).replace(/\s+/g, ' ').trim();
  if (kind === 'customer') ['vatNumber', 'crNumber', 'postalCode', 'buildingNo', 'additionalNo'].forEach(function (k) { if (obj[k] != null) obj[k] = String(obj[k]).replace(/\s+/g, ''); });
  if (hasOwn_(CODE_PREFIX_, kind) && !obj.code) obj.code = nextCode_(kind);

  var saved = writeRow(sheetName, obj);
  if (kind === 'product') noteProductCost_(saved, costBefore, user.id);
  if (kind === 'stock_item') noteStockItemCost_(saved, stockBefore, user.id);
  if (rateBefore) rateChanges_(kind, rateBefore, saved, user.id, { via: req.importing ? 'import' : 'save' });
  if (colBefore && saved.collectorUserId && saved.collectorUserId !== colBefore) moveWaitingRequests_(saved.id, colBefore, saved.collectorUserId, user.id);
  logAudit_('admin_save_' + kind, user.id, saved.id);
  if (typeof relinkNote !== 'undefined' && relinkNote) logAudit_('product_stock_relink', user.id, relinkNote);
  if (!req.noTranslate) fillTranslations_(translatableOf_(saved));
  return { ok: true, entity: saved };
}

// ---------- Price and rate history (2026-10-04) ----------
// Every change to a price, a cost, a delivery fee or a driver's commission is
// kept, old and new, with who and when (the user: "any update should not
// impact the old data and should have history"). A saved day carries the
// amounts it was worked out with, so a change never rewrites it; this sheet
// is the record of what stood when. Maps (fees and commissions per item)
// are compared item by item.
var RATE_FIELDS_ = { product: ['unitPrice', 'priceLocked', 'unitCost'], customer: ['deliveryFees', 'commissions'], channel: ['deliveryFees', 'commissions'], stock_item: ['gasCost', 'cylinderCost', 'unitCost'] };
function rateVal_(v) { if (v === undefined || v === null || v === '') return null; var n = Number(v); return isFinite(n) ? Math.round(n * 10000) / 10000 : String(v); }
function rateChanges_(kind, before, after, userId, extra) {
  if (!hasOwn_(RATE_FIELDS_, kind) || !after) return [];
  before = before || {}; extra = extra || {};
  var found = [];
  RATE_FIELDS_[kind].forEach(function (f) {
    var a = before[f], b = after[f];
    if (f === 'priceLocked') { if (!!a !== !!b) found.push({ field: f, productId: null, from: !!a, to: !!b }); return; }
    if ((a && typeof a === 'object') || (b && typeof b === 'object')) {
      var am = a && typeof a === 'object' ? a : {}, bm = b && typeof b === 'object' ? b : {}, keys = Object.create(null);
      safeOwnKeys_(am).forEach(function (k) { keys[k] = 1; });
      safeOwnKeys_(bm).forEach(function (k) { keys[k] = 1; });
      Object.keys(keys).forEach(function (pid) {
        var x = rateVal_(hasOwn_(am, pid) ? am[pid] : null), y = rateVal_(hasOwn_(bm, pid) ? bm[pid] : null);
        if (x == null) x = 0; if (y == null) y = 0;
        if (String(x) !== String(y)) found.push({ field: f, productId: pid, from: x, to: y });
      });
      return;
    }
    var x1 = rateVal_(a), y1 = rateVal_(b);
    if (x1 == null) x1 = 0; if (y1 == null) y1 = 0;
    if (String(x1) !== String(y1)) found.push({ field: f, productId: null, from: x1, to: y1 });
  });
  var at = new Date().toISOString();
  var rows = found.map(function (c) {
    // a cost or price says whether it was a figure with VAT or before it, and the rate (2026-10-07)
    var isCost = ['unitCost', 'gasCost', 'cylinderCost'].indexOf(c.field) >= 0;
    return { id: Utilities.getUuid(), kind: kind, recordId: after.id, recordName: String(after.name || after.label || ''), field: c.field, productId: c.productId,
      from: c.from, to: c.to, fromDate: extra.fromDate || todayRiyadh_(), reason: extra.reason || '', via: extra.via || 'save', by: userId || 'system', at: at,
      vatIncl: isCost ? config_().costIncludeVat !== false : config_().salesIncludeVat !== false, vatRate: vatRateOn_(extra.fromDate || todayRiyadh_()) };
  });
  if (extra.collect) Array.prototype.push.apply(extra.collect, rows);
  else rateChangesWrite_(rows, userId);
  return rows;
}
function rateChangesWrite_(rows, userId) {
  if (!rows.length) return;
  try { costAppendMany_(SHEETS.RATE_CHANGES, rows); }
  catch (e) {
    logAudit_('rate_history_unwritten', userId || 'system', rows.map(function (r) { return r.kind + ':' + r.recordId + ' ' + r.field + (r.productId ? '[' + r.productId + ']' : '') + ' ' + r.from + '>' + r.to; }).join('; ').slice(0, 4000));
  }
}
// A record's history, newest first. Company-wide roles read it; a cost only
// for those who read costs.
function actionGetRateHistory_(req, user) {
  if (!isCompanyWide_(user.role)) return { ok: false, error: 'forbidden' };
  if (!hasOwn_(RATE_FIELDS_, req.kind)) return { ok: false, error: 'invalid_kind' };
  var seeCost = costCanRead_(user);
  // a sales item's cost lives on the inventory item it moves (and the one an exchange
  // takes back): its history shows those items' cost changes too (2026-10-07)
  var linked = Object.create(null);
  if (req.kind === 'product') {
    var lp = getById_(SHEETS.PRODUCTS, req.id);
    if (lp) [lp.stockItemId, lp.returnItemId].forEach(function (x) { if (x) linked[x] = true; });
  }
  var rows = readSheet(SHEETS.RATE_CHANGES).filter(function (r) {
    var mine = (r.kind === req.kind && r.recordId === req.id) || (r.kind === 'stock_item' && hasOwn_(linked, r.recordId));
    return mine && (seeCost || ['unitCost', 'gasCost', 'cylinderCost'].indexOf(r.field) < 0);
  })
    .sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
  return { ok: true, changes: rows };
}

// ---------- Translations ----------
// Names are typed in Arabic. The client shows them in English or Urdu from
// the translations sheet, which Google Translate fills when a name is saved.
// A name that already carries Latin letters ("النسيم Al-Naseem") is left to
// the client, which shows its Latin part. A failed translation never fails
// the save; adminFillTranslations catches the gaps up later.
var TR_FIELDS_ = ['name', 'label', 'city', 'stockName', 'holderName'];
// Which language a name was typed in: 'en' (Latin letters), 'ur' (Arabic script
// with an Urdu-only letter), 'ar' (other Arabic script). A name mixing Latin and
// Arabic letters ("النسيم Al-Naseem") returns null: it already carries its own
// Latin part and is left to the client. A plate's single letters are not a word.
var URDU_LETTERS_ = /[ٹڈڑںےۓہھگچپژکی]/;
function srcLangOf_(s) {
  s = String(s == null ? '' : s).trim();
  if (!s) return null;
  var latin = /[A-Za-z]/.test(s), arab = /[؀-ۿ]/.test(s);
  if (latin && arab) return null;
  if (latin) return /[A-Za-z]{2,}/.test(s) ? 'en' : null;
  if (!/[؀-ۿ]{2,}/.test(s)) return null;
  return URDU_LETTERS_.test(s) ? 'ur' : 'ar';
}
function needsTranslation_(s) { return !!srcLangOf_(s); }
function translatableOf_(obj) {
  return TR_FIELDS_.map(function (k) { return obj && obj[k]; }).filter(needsTranslation_).map(function (s) { return String(s).trim(); });
}
function translationIndex_() {
  var m = {};
  readSheet(SHEETS.TRANSLATIONS).forEach(function (r) { if (r.src) m[r.src] = r; });
  return m;
}
// one request per chunk of lines, so an import of a hundred names is a few
// calls, not two hundred; a chunk whose line count comes back different is
// done one line at a time instead
function machineTranslate_(list, to, from) {
  from = from || 'ar';
  var out = [], i = 0;
  while (i < list.length) {
    var chunk = [], size = 0;
    while (i < list.length && chunk.length < 80 && size + list[i].length < 4500) { chunk.push(list[i]); size += list[i].length + 1; i++; }
    if (!chunk.length) { chunk.push(list[i]); i++; }
    var lines = String(LanguageApp.translate(chunk.join('\n'), from, to)).split('\n');
    if (lines.length !== chunk.length) lines = chunk.map(function (s) { return String(LanguageApp.translate(s, from, to)); });
    lines.forEach(function (l) { out.push(String(l).trim()); });
  }
  return out;
}
// A row is keyed by the name as typed: {src, ar, en, ur, srcLang, auto}. The
// source language's own column holds the typed text; the other two are filled
// by Google Translate. Rows from before srcLang existed are Arabic-sourced.
// opts.max limits one run (the catch-up goes in slices).
function fillTranslations_(srcs, opts) {
  var idx = translationIndex_(), seen = {}, todo = [];
  (srcs || []).forEach(function (s) {
    if (!needsTranslation_(s)) return;
    s = String(s).trim();
    if (seen[s] || hasOwn_(idx, s)) return;
    seen[s] = true; todo.push(s);
  });
  if (opts && opts.max && todo.length > opts.max) todo = todo.slice(0, opts.max);
  if (!todo.length) return 0;
  var rows = [];
  try {
    ['ar', 'en', 'ur'].forEach(function (lang) {
      var group = todo.filter(function (s) { return srcLangOf_(s) === lang; });
      if (!group.length) return;
      var got = {};
      ['ar', 'en', 'ur'].forEach(function (to) {
        if (to === lang) return;
        got[to] = machineTranslate_(group, to, lang);
      });
      group.forEach(function (s, i) {
        var row = { src: s, ar: '', en: '', ur: '', srcLang: lang, auto: true };
        ['ar', 'en', 'ur'].forEach(function (l) { row[l] = l === lang ? s : (got[l][i] || ''); });
        rows.push(row);
      });
    });
  } catch (e) { return 0; }
  rows.forEach(function (r) { writeRow(SHEETS.TRANSLATIONS, r); });
  return rows.length;
}
// every name in master data, for filling the gaps in one go
function allTranslatable_() {
  var out = [];
  safeOwnKeys_(ENTITY_SHEET).forEach(function (k) { readSheet(ENTITY_SHEET[k]).forEach(function (r) { out = out.concat(translatableOf_(r)); }); });
  readSheet(SHEETS.USERS).forEach(function (u) { out = out.concat(translatableOf_({ name: u.name })); });
  return out;
}
// names in master data that have no translations row yet
function translationsMissing_() {
  var idx = translationIndex_(), seen = {};
  return allTranslatable_().filter(function (s) {
    s = String(s).trim();
    if (seen[s] || hasOwn_(idx, s)) return false;
    seen[s] = true; return true;
  });
}
// A slice at a time: a request that calls Google Translate hundreds of times
// outlives the web app's limit and holds everyone else up (live, 2026-10-06).
var TR_SLICE_ = 25;
function actionAdminFillTranslations_(req, user) {
  requireMd_(user, 'md_edit');
  var added = fillTranslations_(translationsMissing_(), { max: 60 });
  logAudit_('admin_fill_translations', user.id, String(added));
  return { ok: true, added: added, left: translationsMissing_().length };
}
// After the deploy every name of every kind gets the other two languages, so
// nobody has to press the button. Never inside a person's request: only the
// warm-up GET ping runs it (doGet), one slice per ping, one ping at a time.
// Done when nothing is missing; a slice that added nothing (Translate down)
// waits an hour.
function translationsCatchUpStep_(max) {
  var flag = 'TRANSLATIONS_ALL_KINDS_V2', props = scriptProps_();
  if (props[flag]) return { done: true };
  var tried = props[flag + '_TRIED'];
  if (tried && Date.now() - new Date(tried).getTime() < 3600000) return { waiting: true };
  var cache = CacheService.getScriptCache();
  if (cache.get('TR_CATCHUP_RUNNING')) return { busy: true };
  cache.put('TR_CATCHUP_RUNNING', '1', 300);
  try {
    var missing = translationsMissing_();
    // a name Translate keeps refusing is set aside for an hour, so it never holds the rest up
    var slice = missing.filter(function (s) { return !cache.get('trf:' + s.slice(0, 200)); }).slice(0, max || TR_SLICE_);
    var added = slice.length ? fillTranslations_(slice) : 0;
    if (slice.length && !added) {
      slice.forEach(function (s) {
        if (fillTranslations_([s])) added++;
        else cache.put('trf:' + s.slice(0, 200), '1', 3600);
      });
      if (!added) setScriptProp_(flag + '_TRIED', new Date().toISOString());
    }
    var left = missing.length ? translationsMissing_().length : 0;
    if (!left) setScriptProp_(flag, new Date().toISOString());
    return { added: added, left: left };
  } finally { cache.remove('TR_CATCHUP_RUNNING'); }
}
// {src, ar, en, ur} or {rows:[...]}: a blank column keeps what is there
function actionAdminSaveTranslation_(req, user) {
  requireMd_(user, 'md_edit');
  var rows = Array.isArray(req.rows) ? req.rows : [{ src: req.src, ar: req.ar, en: req.en, ur: req.ur }];
  if (!rows.length || rows.length > 1000) return { ok: false, error: 'invalid_input' };
  for (var i = 0; i < rows.length; i++) {
    if (!rows[i] || !String(rows[i].src || '').trim()) return { ok: false, error: 'invalid_input' };
  }
  var idx = translationIndex_(), n = 0;
  rows.forEach(function (r) {
    var src = String(r.src).trim();
    var row = hasOwn_(idx, src) ? idx[src] : { src: src, ar: '', en: '', ur: '' };
    if (!row.srcLang) row.srcLang = srcLangOf_(src) || 'ar';
    var vals = {};
    ['ar', 'en', 'ur'].forEach(function (l) { vals[l] = l === row.srcLang ? '' : String(r[l] == null ? '' : r[l]).trim(); });
    if (!vals.ar && !vals.en && !vals.ur && row.id) return;
    ['ar', 'en', 'ur'].forEach(function (l) { if (vals[l]) row[l] = vals[l]; });
    row[row.srcLang] = src;
    row.auto = false;
    idx[src] = writeRow(SHEETS.TRANSLATIONS, row);
    n++;
  });
  logAudit_('admin_save_translation', user.id, rows.length === 1 ? String(rows[0].src).slice(0, 80) : String(n));
  return { ok: true, saved: n };
}

function actionAdminDeleteEntity_(req, user) {
  requireMd_(user, 'md_delete');
  var kind = req.kind;
  if (kind === 'cost_type' && mdCostError_(user, kind, null, {})) return { ok: false, error: 'forbidden' };
  var sheetName = hasOwn_(ENTITY_SHEET, kind) ? ENTITY_SHEET[kind] : null;
  if (!sheetName) return { ok: false, error: 'invalid_kind' };
  var target = getById_(sheetName, req.id);
  if (!target) return { ok: false, error: 'not_found' };
  if (kind === 'city') {
    var ck = normalizeName_(target.name);
    var used = readSheet(SHEETS.LOCATIONS).concat(readSheet(SHEETS.ZONES), readSheet(SHEETS.CUSTOMERS)).some(function (r) { return r.city && normalizeName_(r.city) === ck; });
    if (used) return { ok: false, error: 'has_children' };
  }

  var children = hasOwn_(ENTITY_CHILDREN, kind) ? ENTITY_CHILDREN[kind] : [];
  for (var i = 0; i < children.length; i++) {
    var rule = children[i];
    var rows = readSheet(rule.sheet);
    for (var j = 0; j < rows.length; j++) {
      if (rows[j][rule.field] !== req.id) continue;
      if (rule.ownerType && rows[j].ownerType !== rule.ownerType) continue;
      if (rule.sourceType && rows[j].sourceType !== rule.sourceType) continue;
      if (rule.centreType && rows[j].centreType !== rule.centreType) continue;
      if (rule.live && (rows[j].voided || rows[j].status === 'voided')) continue;
      return { ok: false, error: 'has_children' };
    }
  }

  deleteRow_(sheetName, req.id);
  logAudit_('admin_delete_' + kind, user.id, req.id);
  return { ok: true };
}

// ---------- Config ----------

// The whole config row is written back, so a change runs under the script lock against a fresh read:
// a permissions save in between would otherwise be overwritten (2026-12-11).
function actionAdminSetConfig_(req, user) {
  requireManager_(user);
  var lock = scriptLock_();
  lock.waitLock(30000);
  freshenExec_();
  try { return adminSetConfigLocked_(req, user); } finally { lock.releaseLock(); }
}
function adminSetConfigLocked_(req, user) {
  var cfg = configRW_();
  var d = req.data || {};
  var before = JSON.stringify(cfg);
  // a rate, not a percentage: 0.15 is 15%
  if (d.vatRate != null && (!(Number(d.vatRate) >= 0) || Number(d.vatRate) >= 1)) return { ok: false, error: 'invalid_vat' };
  ['staleThresholdHours', 'heldThresholdHours', 'secondApprovalThreshold'].forEach(function (k) {
    if (d[k] != null && !(Number(d[k]) >= 0)) d.__bad = true;
  });
  if (d.__bad) return { ok: false, error: 'invalid_setting' };
  // Going live is one way: once on, nothing in the app turns it off, so
  // "start a fresh round" can never be run against real data.
  if (d.liveLocked === false && cfg.liveLocked === true) return { ok: false, error: 'live_locked' };
  if (d.liveLocked === true) { cfg.liveLocked = true; cfg.liveLockedAt = new Date().toISOString(); cfg.liveLockedBy = user.id; }
  // a day saved before the change keeps being worked out at the rate of its
  // own date: the old rate is kept with the last day it stood (vatRateOn_).
  // A second change the same day keeps the first record.
  if (d.vatRate != null) {
    var vatWas = typeof cfg.vatRate === 'number' ? cfg.vatRate : 0.15;
    if (Number(d.vatRate) !== vatWas) {
      var vatUntil = Utilities.formatDate(new Date(Date.now() - 86400000), 'Asia/Riyadh', 'yyyy-MM-dd');
      var vh = Array.isArray(cfg.vatHistory) ? cfg.vatHistory.slice() : [];
      if (!vh.length || String(vh[vh.length - 1].until) < vatUntil) vh.push({ rate: vatWas, until: vatUntil });
      cfg.vatHistory = vh;
    }
    cfg.vatRate = Number(d.vatRate);
  }
  if (d.senderName != null) cfg.senderName = String(d.senderName);
  if (d.staleThresholdHours != null) cfg.staleThresholdHours = Number(d.staleThresholdHours);
  if (d.heldThresholdHours != null) cfg.heldThresholdHours = Number(d.heldThresholdHours);
  if (d.secondApprovalThreshold != null) cfg.secondApprovalThreshold = Number(d.secondApprovalThreshold);
  if (d.areaManagerBulkUploadEnabled != null) cfg.areaManagerBulkUploadEnabled = !!d.areaManagerBulkUploadEnabled;
  // the first business day entered store by store and car by car; empty turns it off (2027)
  if (d.branchDayFrom != null) {
    if (d.branchDayFrom !== '' && !invDateOk_(String(d.branchDayFrom))) return { ok: false, error: 'invalid_date' };
    cfg.branchDayFrom = String(d.branchDayFrom);
  }
  // branch managers enter their own store and cars on the same page (off by default)
  if (d.branchDayStores != null) cfg.branchDayStores = d.branchDayStores === true;
  if (d.planWeather != null) cfg.planWeather = d.planWeather === true; // the weather in the purchasing plan, off by default
  if (d.purchasePlan != null) cfg.purchasePlan = d.purchasePlan === true; // the daily purchasing plan, off by default
  if (d.posSalesEnabled != null) cfg.posSalesEnabled = !!d.posSalesEnabled;
  // whether the prices typed at the branches hold VAT (profit is read without it)
  if (d.salesIncludeVat != null) {
    // the old setting is kept with the last day it stood, so older credit sales keep their basis (2026-10-07)
    var inclWas = cfg.salesIncludeVat !== false;
    if (!!d.salesIncludeVat !== inclWas) {
      var inclUntil = Utilities.formatDate(new Date(Date.now() - 86400000), 'Asia/Riyadh', 'yyyy-MM-dd');
      var ih = Array.isArray(cfg.salesIncludeVatHistory) ? cfg.salesIncludeVatHistory.slice() : [];
      if (!ih.length || String(ih[ih.length - 1].until) < inclUntil) ih.push({ value: inclWas, until: inclUntil });
      cfg.salesIncludeVatHistory = ih;
    }
    cfg.salesIncludeVat = !!d.salesIncludeVat;
  }
  // whether unit costs are typed with VAT (cost of goods and stock values are read without it)
  if (d.costIncludeVat != null) cfg.costIncludeVat = !!d.costIncludeVat;
  // stock controls and valuation (2026-10-07)
  if (d.invControls != null) cfg.invControls = !!d.invControls;
  // a discount on one line above this is flagged for Finance (0 = no limit)
  if (d.receiptDiffLimit != null) { var rl = Number(d.receiptDiffLimit); if (!isFinite(rl) || rl < 0) return { ok: false, error: 'invalid_setting' }; cfg.receiptDiffLimit = rl; }
  if (d.blindReceipt != null) cfg.blindReceipt = !!d.blindReceipt;
  if (d.discountLimit != null) { var dl = Number(d.discountLimit); if (!isFinite(dl) || dl < 0) return { ok: false, error: 'invalid_setting' }; cfg.discountLimit = dl; }
  if (d.invValuation != null) { if (['average', 'standard'].indexOf(d.invValuation) < 0) return { ok: false, error: 'invalid_setting' }; cfg.invValuation = d.invValuation; }
  // the seller on every invoice (2026-10-06): the company's legal names, VAT and CR numbers, national address and bank
  if (d.company != null) {
    var co = companyClean_(d.company);
    if (co.error) return { ok: false, error: co.error };
    cfg.company = co.company;
  }
  writeRow(SHEETS.CONFIG, cfg);
  // what changed, from what to what — a settings change moves money too
  var was = JSON.parse(before), diff = [];
  ['vatRate', 'staleThresholdHours', 'heldThresholdHours', 'secondApprovalThreshold', 'receiptDiffLimit', 'blindReceipt', 'areaManagerBulkUploadEnabled', 'branchDayFrom', 'branchDayStores', 'purchasePlan', 'planWeather', 'posSalesEnabled', 'salesIncludeVat', 'costIncludeVat', 'liveLocked', 'senderName'].forEach(function (k) {
    if (String(was[k]) !== String(cfg[k])) diff.push(k + ': ' + was[k] + ' → ' + cfg[k]);
  });
  if (JSON.stringify(was.company || {}) !== JSON.stringify(cfg.company || {})) diff.push('company: ' + JSON.stringify(cfg.company || {}));
  logAudit_('admin_set_config', user.id, diff.join('; ') || 'no change');
  return { ok: true, config: cfg };
}

// ---------- First-run bootstrap ----------
// Run this ONCE from the Apps Script editor (Run > setupFirstAdmin) after
// deploying — there is no admin yet, so the web app's adminCreateUser
// action has nothing to authenticate against. Edit the two constants below
// before running. See SETUP.md.

function setupFirstAdmin() {
  var ADMIN_NAME = 'Admin';
  var ADMIN_EMAIL = 'CHANGE_ME@bestgas.sa';

  if (ADMIN_EMAIL.indexOf('CHANGE_ME') >= 0) {
    throw new Error('Edit ADMIN_EMAIL in setupFirstAdmin() before running it.');
  }
  if (userByEmail_(ADMIN_EMAIL)) {
    throw new Error('That email already has an account.');
  }

  var temp = randomPassword_();
  var salt = randomSalt_();
  var admin = {
    id: Utilities.getUuid(),
    name: ADMIN_NAME,
    email: ADMIN_EMAIL,
    role: 'admin',
    active: true,
    language: 'ar',
    salt: salt,
    pass: hashPw_(temp, salt),
    mustChangePw: true
  };
  writeRow(SHEETS.USERS, admin);
  sendInvite_(admin, temp);
  Logger.log('First admin created for ' + ADMIN_EMAIL + '; the temporary sign-in was emailed, not logged.');
}

// ---------- Starting a fresh test round ----------
// The tabs that hold movement, as opposed to the org itself. Renaming these
// is what "start fresh" means here: nothing is deleted, and the previous
// round stays in the workbook under a dated name.
var TRANSACTIONAL_SHEETS_ = [
  SHEETS.ENTRIES, SHEETS.HANDOFFS, SHEETS.AREA_BULK_BATCHES,
  // invoices and customer payments point at the sales they answer (2026-10-06)
  SHEETS.CUSTOMER_PAYMENTS, SHEETS.SALES_INVOICES,
  SHEETS.BANK_LINES, SHEETS.RISK_ITEMS,
  // the stock movements balance against the sales: one without the other would
  // leave every branch's stock with purchases and no sales (2026-10-05)
  SHEETS.INV_MOVES,
  // a fresh round takes the archive with it: an old round's run restored into a new one would mix them
  SHEETS.ARCHIVE_RUNS, SHEETS.ARCHIVED_ROWS
];
// The audit trail is not in the list (security review 2026-10-04): a fresh round
// must never hide who did what.

// Nothing submitted is ever taken out of the live sheets again (the user, 2026-10-29: "no one
// at all can delete any transactions after submitted"). Archiving a date range and starting a
// fresh test round both refuse; a mistake is cancelled, which keeps the row with its reason.
var ARCHIVE_OFF_ = true;
function actionAdminArchiveTransactions_(req, user) {
  requireManager_(user);
  if (ARCHIVE_OFF_) return { ok: false, error: 'archiving_disabled' };
  // A word the caller has to type, so this can never be one stray tap.
  if (String(req.confirm || '') !== 'ARCHIVE') return { ok: false, error: 'confirm_required' };
  if (config_().liveLocked === true) return { ok: false, error: 'live_locked' };
  // cash on its way would vanish with the round, unless the caller says so: while
  // testing (before go-live) a round may be archived with open handovers in it (2026-10-06)
  if (req.includeOpen !== true && readSheet(SHEETS.HANDOFFS).some(function (h) { return ['pending', 'pending_deputy', 'disputed'].indexOf(h.status) >= 0; })) return { ok: false, error: 'cash_in_flight' };

  var ss = spreadsheet_();
  var stamp = Utilities.formatDate(new Date(), 'Asia/Riyadh', 'yyyy-MM-dd_HHmmss');
  var archived = [];
  for (var i = 0; i < TRANSACTIONAL_SHEETS_.length; i++) {
    var name = TRANSACTIONAL_SHEETS_[i];
    var sh = ss.getSheetByName(name);
    if (!sh) continue;
    var rows = Math.max(0, sh.getLastRow() - 1);
    if (!rows) continue;                       // nothing in it, leave it alone
    // Google Sheets refuses a duplicate tab name, and a second round started
    // straight after the first (the audit tab always holds the first round's
    // own line) would otherwise reuse this one and fail half-way through.
    var target = name + '_archive_' + stamp, n = 2;
    while (ss.getSheetByName(target)) target = name + '_archive_' + stamp + '_' + (n++);
    sh.setName(target);
    archived.push({ sheet: name, rows: rows, archivedAs: target });
    delete exec_().sheets[name];
    bumpVersion_(name);                        // every cached copy is now stale
  }
  // sheet_() recreates each one empty on the next read, including the audit
  // tab this line writes into.
  logAudit_('admin_archive_transactions', user.id, archived.map(function (a) { return a.sheet + ':' + a.rows; }).join(', ') || 'nothing to archive');
  return { ok: true, archived: archived, stamp: stamp };
}

// ---------- Reference data (used by every role to render forms/pickers) ----------

// Collectors used to belong to areas; they belong to branches now. This
// writes each area's collector onto its branches that have none of their
// own, then clears it from the area — every branch keeps exactly the
// collector it already had, and no hidden area-level link is left behind
// to trip the one-area rule when that collector is moved later.
// Returns how many branches it wrote.
function migrateBranchCollectors_() {
  var legacy = readSheet(SHEETS.CLUSTERS).filter(function (c) { return c.collectorUserId; });
  if (!legacy.length) return 0;
  var moved = 0;
  readSheet(SHEETS.LOCATIONS).forEach(function (l) {
    if (l.collectorUserId) return;
    var c = legacy.filter(function (x) { return x.id === l.clusterId; })[0];
    if (!c) return;
    l.collectorUserId = c.collectorUserId;
    writeRow(SHEETS.LOCATIONS, l);
    logAudit_('migrate_branch_collector', 'system', l.id + ' <- ' + c.collectorUserId + ' (area ' + c.id + ')');
    moved++;
  });
  legacy.forEach(function (c) {
    var was = c.collectorUserId;
    c.collectorUserId = '';
    writeRow(SHEETS.CLUSTERS, c);
    logAudit_('migrate_area_collector_cleared', 'system', c.id + ' (was ' + was + ')');
  });
  return moved;
}

// Runs the move above on the first request after the update, then never again.
function migrateBranchCollectorsOnce_() {
  runOnce_('MIGRATED_BRANCH_COLLECTORS', migrateBranchCollectors_);
}

// ---------- Credit customers and the city list ----------
// One spelling for comparing names: the same customer typed with a different
// alef, ta marbuta, hamza seat, diacritics, tatweel, spacing or letter case
// must be caught as the same customer, or the list fills with near-twins and
// credit owed by one customer is split across several records.
function normalizeName_(s) {
  return String(s == null ? '' : s)
    .replace(/[\u064B-\u065F\u0670\u0640\u200B-\u200F\u202A-\u202E\u061C\uFEFF]/g, '')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/[\u0649\u06CC]/g, '\u064A')
    .replace(/\u06A9/g, '\u0643')
    .replace(/[\u0629\u06C1\u06C3\u06D5]/g, '\u0647')
    .replace(/\u0624/g, '\u0648')
    .replace(/\u0626/g, '\u064A')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Main Saudi cities, so a new system starts with a list to pick from.
var DEFAULT_CITIES_ = [
  'الرياض', 'جدة', 'مكة المكرمة', 'المدينة المنورة', 'الدمام', 'الخبر', 'الظهران',
  'الأحساء', 'الهفوف', 'القطيف', 'الجبيل', 'الخفجي', 'رأس تنورة', 'بقيق', 'النعيرية',
  'حفر الباطن', 'الطائف', 'تبوك', 'بريدة', 'عنيزة', 'الرس', 'حائل', 'أبها',
  'خميس مشيط', 'محايل عسير', 'بيشة', 'النماص', 'جازان', 'صبيا', 'أبو عريش', 'نجران',
  'الباحة', 'الخرج', 'الدوادمي', 'المجمعة', 'الزلفي', 'شقراء', 'وادي الدواسر', 'ينبع',
  'رابغ', 'القنفذة', 'الليث', 'سكاكا', 'عرعر', 'القريات', 'رفحاء', 'طريف', 'الوجه', 'ضباء'
];

// The customer already on file under this name, other than `selfId`.
function customerDuplicateOf_(name, selfId) {
  var key = normalizeName_(name);
  if (!key) return null;
  return readSheet(SHEETS.CUSTOMERS).filter(function (c) {
    return c.id !== selfId && normalizeName_(c.name) === key;
  })[0] || null;
}

function cityDuplicateOf_(name, selfId) {
  var key = normalizeName_(name);
  if (!key) return null;
  return readSheet(SHEETS.CITIES).filter(function (c) {
    return c.id !== selfId && normalizeName_(c.name) === key;
  })[0] || null;
}

// Every record the system keeps gets a number of its own, with a prefix that
// says what it is: BR-0001 a branch, AR-0001 an area, and so on. The counter
// for each kind lives in a script property (SEQ_<kind>), so a deleted
// record's number is never handed out again. Call it while holding the
// script lock.
var CODE_PREFIX_ = {
  location: 'BR', cluster: 'AR', city: 'CT', zone: 'ZN', store: 'ST', car: 'CR', pos: 'POS',
  product: 'PR', income_item: 'INC', expense_item: 'EXP', customer: 'CUS', user: 'EMP', channel: 'CH', cost_type: 'CST', stock_item: 'STK', customer_company: 'CG'
};
function codeSheet_(kind) { return kind === 'user' ? SHEETS.USERS : kind === 'customer_company' ? SHEETS.CUSTOMER_COMPANIES : ENTITY_SHEET[kind]; }
function isCodedSheet_(name) {
  return Object.keys(CODE_PREFIX_).some(function (k) { return codeSheet_(k) === name; });
}
function nextCode_(kind) {
  var prefix = CODE_PREFIX_[kind];
  var key = 'SEQ_' + kind;
  var max = Number(PropertiesService.getScriptProperties().getProperty(key) || 0);
  var re = new RegExp('^' + prefix + '-(\\d+)$');
  readSheet(codeSheet_(kind)).forEach(function (r) {
    var m = re.exec(String(r.code || ''));
    if (m && Number(m[1]) > max) max = Number(m[1]);
  });
  max += 1;
  setScriptProp_(key, String(max));
  var n = String(max);
  while (n.length < 4) n = '0' + n;
  return prefix + '-' + n;
}

// Numbers every record saved before numbering existed, in the order the
// rows were written. Never renumbers. Returns how many it numbered.
function backfillCodes_() {
  var done = 0;
  var lock = scriptLock_();
  Object.keys(CODE_PREFIX_).forEach(function (kind) {
    readSheet(codeSheet_(kind)).forEach(function (r) {
      if (r.code) return;
      lock.waitLock(30000);
      try {
        freshenExec_();
        var cur = getById_(codeSheet_(kind), r.id);
        if (!cur || cur.code) return;
        cur.code = nextCode_(kind);
        writeRow(codeSheet_(kind), cur);
        done++;
      } finally {
        try { lock.releaseLock(); } catch (e) {}
      }
    });
  });
  return done;
}

function backfillCodesOnce_() {
  runOnce_('CODES_BACKFILLED', backfillCodes_);
  // a second pass catches any number a request erased by writing back a copy
  // it had read before the first pass (fixed in writeRow since)
  runOnce_('CODES_BACKFILLED_2', backfillCodes_);
}

// Runs fn once across every execution: the job is claimed under the lock on a
// fresh read of the script properties, run outside it (its writes take the
// lock row by row), then marked done. A claim older than ten minutes belongs
// to a run that died (Apps Script stops at six) and is taken over.
function runOnce_(flag, fn) {
  if (scriptProps_()[flag]) return false;
  var props = PropertiesService.getScriptProperties();
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    freshenExec_();
    if (props.getProperty(flag)) return false;
    var claim = props.getProperty(flag + '_CLAIM');
    if (claim && Date.now() - new Date(claim).getTime() < 10 * 60000) return false;
    setScriptProp_(flag + '_CLAIM', new Date().toISOString());
  } finally {
    lock.releaseLock();
  }
  fn();
  setScriptProp_(flag, new Date().toISOString());
  return true;
}

// Run once by the script owner from the Apps Script editor (Run ▸ installDailyTriggers).
// A web request cannot create triggers: the owner must grant the "manage triggers"
// permission, and the editor asks for it on this run (found 2026-11-25: both the
// purchases digest and the missing-entries mail had logged *_trigger_failed).
// Safe to run again: a trigger already there is left as it is.
function installDailyTriggers() {
  var want = [
    { fn: 'purchasesDigestDaily_', hour: 23 },
    { fn: 'missingEntriesDaily_', hour: 7 },
    // WhatsApp (2026-12-07): each does nothing until switched on in Admin › Settings › WhatsApp
    { fn: 'waRemindersDaily_', hour: 8 },
    { fn: 'waDailyReportsDaily_', hour: 21 }
  ];
  var have = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  var made = [];
  want.forEach(function (w) {
    if (have.indexOf(w.fn) >= 0) return;
    ScriptApp.newTrigger(w.fn).timeBased().atHour(w.hour).everyDays(1).inTimezone('Asia/Riyadh').create();
    made.push(w.fn + ' ' + w.hour + ':00');
  });
  logAudit_('daily_triggers_installed', 'system', made.length ? made.join(', ') : 'already there');
  console.log(made.length ? 'Created: ' + made.join(', ') : 'All the daily triggers were already there.');
  return made;
}

// The data jobs that run once after an update. Each keeps its own flag, so
// calling this on every request costs one read of the script properties.
function runOneTimeMigrations_() {
  migrateBranchCollectorsOnce_();
  seedCitiesOnce_();
  seedCustomersOnce_();
  backfillCodesOnce_();
  seedCostTypesOnce_();
  seedCustomerPaymentItemOnce_(); seedCompanyOnce_();
  txNumberLater_();
  // the translations catch-up is not here: it runs from doGet only (translationsCatchUpStep_)
  // the app became Best Gas Collections; the sender name saved at setup still
  // said the old default (a name someone chose is kept)
  // the day's purchases, mailed at 11 pm (2026-11-04)
  runOnce_('PURCHASES_DIGEST_TRIGGER', function () {
    try {
      var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'purchasesDigestDaily_'; });
      if (!has) ScriptApp.newTrigger('purchasesDigestDaily_').timeBased().everyDays(1).atHour(23).create();
    } catch (eT) { try { logAudit_('purchases_digest_trigger_failed', 'system', String(eT).slice(0, 300)); } catch (eA) {} }
  });
  // active branches with nothing posted yesterday, mailed at 07:00 Riyadh (2026-11-25)
  runOnce_('MISSING_ENTRIES_TRIGGER', function () {
    try {
      var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'missingEntriesDaily_'; });
      if (!has) ScriptApp.newTrigger('missingEntriesDaily_').timeBased().atHour(7).everyDays(1).inTimezone('Asia/Riyadh').create();
    } catch (eT) { try { logAudit_('missing_entries_trigger_failed', 'system', String(eT).slice(0, 300)); } catch (eA) {} }
  });
  runOnce_('SENDER_RENAMED', function () {
    var c = configRW_();
    if (!c.senderName || c.senderName === 'Best Gas Cash Collection') { c.senderName = 'Best Gas Collections'; writeRow(SHEETS.CONFIG, c); }
  });
}

// A customer by internal number (any letter case) or by name (normalised).
function findCustomer_(text) {
  var t = String(text == null ? '' : text).trim();
  if (!t) return null;
  var up = t.toUpperCase(), key = normalizeName_(t);
  var rows = readSheet(SHEETS.CUSTOMERS);
  for (var i = 0; i < rows.length; i++) if (String(rows[i].code || '').toUpperCase() === up) return rows[i];
  for (var j = 0; j < rows.length; j++) if (normalizeName_(rows[j].name) === key) return rows[j];
  return null;
}

// Adds each new name once. A name already on file, or repeated earlier in the
// same list, is skipped and reported with the number it already has.
// A row may also carry the driver's commission and the delivery fee per unit
// (2026-10-03, from the company's customer sheet "applies to every product"):
// each is set for every product that is not a service. A blank leaves that
// one as it was; a negative or non-numeric amount refuses the row. With
// opts.update an existing customer is overwritten with the row's amounts
// (reported in updated) instead of being skipped as a duplicate.
function customerRate_(v) {
  if (v === undefined || v === null || String(v).trim() === '') return { none: true };
  var n = Number(String(v).replace(/,/g, '').trim());
  if (!isFinite(n) || n < 0 || n > 100000) return { bad: true };
  return { value: Math.round(n * 100) / 100 };
}
function applyCustomerRates_(c, rates, goods) {
  [['commissions', rates.commission], ['deliveryFees', rates.delivery]].forEach(function (p) {
    if (p[1].none) return;
    var map = Object.create(null);
    var was = c[p[0]] && typeof c[p[0]] === 'object' ? c[p[0]] : {};
    safeOwnKeys_(was).forEach(function (k) { map[k] = was[k]; });
    goods.forEach(function (g) { map[g.id] = p[1].value; });
    var plain = {}; Object.keys(map).forEach(function (k) { plain[k] = map[k]; });
    c[p[0]] = plain;
  });
}
function importCustomers_(rows, opts) {
  opts = opts || {};
  var created = [], skipped = [], updated = [], changes = [];
  var goods = null;
  var lock = scriptLock_();
  try {
  for (var i = 0; i < rows.length; i++) {
    var r = typeof rows[i] === 'string' ? { name: rows[i] } : (rows[i] || {});
    var name = String(r.name || '').replace(/\s+/g, ' ').trim();
    if (!name) { skipped.push({ row: i, name: '', code: null, reason: 'name_required' }); continue; }
    var rates = { commission: customerRate_(r.commission), delivery: customerRate_(r.delivery) };
    if (rates.commission.bad || rates.delivery.bad) { skipped.push({ row: i, name: name, code: null, reason: 'invalid_amount' }); continue; }
    var hasRates = !rates.commission.none || !rates.delivery.none;
    if (hasRates && !goods) goods = readSheet(SHEETS.PRODUCTS).filter(function (p) { return p.type !== 'services'; });
    // one lock per row: the duplicate check, the number and the write together
    lock.waitLock(30000);
    try {
      freshenExec_();
      var dup = customerDuplicateOf_(name, null);
      if (dup) {
        if (opts.update && hasRates) {
          var dupBefore = JSON.parse(JSON.stringify(dup));
          applyCustomerRates_(dup, rates, goods);
          var upd = writeRow(SHEETS.CUSTOMERS, dup);
          updated.push(upd);
          rateChanges_('customer', dupBefore, upd, opts.userId, { via: 'customer_sheet', collect: changes });
        }
        else skipped.push({ row: i, name: name, code: dup.code, reason: 'duplicate' });
        continue;
      }
      var c = { id: Utilities.getUuid(), code: nextCode_('customer'), name: name, active: true };
      if (r.city) c.city = String(r.city).trim();
      if (r.phone) c.phone = String(r.phone).trim();
      if (hasRates) applyCustomerRates_(c, rates, goods);
      var made = writeRow(SHEETS.CUSTOMERS, c);
      created.push(made);
      if (hasRates) rateChanges_('customer', {}, made, opts.userId, { via: 'customer_sheet', collect: changes });
    } finally {
      try { lock.releaseLock(); } catch (e) {}
    }
  }
  } finally {
    // the history in one sheet call, not one per customer, under the lock, and
    // also for the rows saved before a failure part-way
    if (changes.length) {
      lock.waitLock(30000);
      try { freshenExec_(); rateChangesWrite_(changes, opts.userId); } finally { try { lock.releaseLock(); } catch (e) {} }
    }
  }
  return { created: created, skipped: skipped, updated: updated };
}

function actionAdminImportCustomers_(req, user) {
  requireMd_(user, 'md_add');
  if (req.update === true) requireMd_(user, 'md_edit');
  var rows = Array.isArray(req.rows) ? req.rows : [];
  if (!rows.length) return { ok: false, error: 'invalid_input' };
  // each row takes the lock and re-reads the list: 500 finish well inside one run
  if (rows.length > 500) return { ok: false, error: 'too_many_rows' };
  var res = importCustomers_(rows, { update: req.update === true, userId: user.id });
  // the names show in English and Urdu too: the new ones and the ones the sheet updated
  fillTranslations_([].concat.apply([], res.created.concat(res.updated).map(translatableOf_)));
  logAudit_('admin_import_customers', user.id, res.created.length + ' created, ' + res.updated.length + ' updated, ' + res.skipped.length + ' skipped');
  return { ok: true, created: res.created, updated: res.updated, skipped: res.skipped };
}

// The company's customer list ships in CustomerSeed.js, a file that exists in
// the Apps Script project only — never in this repo, which is public. When
// that file defines CUSTOMER_SEED_, the first request imports it once.
function seedCustomersOnce_() {
  if (typeof CUSTOMER_SEED_ === 'undefined' || !CUSTOMER_SEED_ || !CUSTOMER_SEED_.length) return;
  runOnce_('SEEDED_CUSTOMERS', function () {
    var res = importCustomers_(CUSTOMER_SEED_);
    logAudit_('seed_customers', 'system', res.created.length + ' created, ' + res.skipped.length + ' skipped');
  });
}

// The city list: the default cities plus every city a branch or a zone
// already names, each once. Returns how many it added.
function seedCities_() {
  var have = {};
  readSheet(SHEETS.CITIES).forEach(function (c) { have[normalizeName_(c.name)] = true; });
  var names = DEFAULT_CITIES_.slice();
  readSheet(SHEETS.LOCATIONS).concat(readSheet(SHEETS.ZONES)).forEach(function (r) {
    if (r.city) names.push(String(r.city).trim());
  });
  var added = 0;
  var lock = scriptLock_();
  names.forEach(function (n) {
    var k = normalizeName_(n);
    if (!k || have[k]) return;
    have[k] = true;
    lock.waitLock(30000);
    try {
      freshenExec_();
      if (cityDuplicateOf_(n, null)) return;
      writeRow(SHEETS.CITIES, { id: Utilities.getUuid(), code: nextCode_('city'), name: n, active: true });
      added++;
    } finally {
      try { lock.releaseLock(); } catch (e) {}
    }
  });
  return added;
}

function seedCitiesOnce_() {
  runOnce_('SEEDED_CITIES', seedCities_);
}

function actionMeta_(req, user) {
  var locations = readSheet(SHEETS.LOCATIONS);
  var stores = readSheet(SHEETS.STORES);
  var cars = readSheet(SHEETS.CARS);
  var pos = readSheet(SHEETS.POS);
  var clusters = readSheet(SHEETS.CLUSTERS);
  var zones = readSheet(SHEETS.ZONES);
  var products = readSheet(SHEETS.PRODUCTS);
  var incomeItems = readSheet(SHEETS.INCOME_ITEMS);
  var expenseItems = readSheet(SHEETS.EXPENSE_ITEMS);
  var customers = readSheet(SHEETS.CUSTOMERS);
  // each customer's contract in force, for the credit-sale form and the customer pages (Contracts.gs)
  try { var conBy = qtActiveContracts_(); customers = customers.map(function (c) { if (!conBy[c.id]) return c; var o = {}; safeOwnKeys_(c).forEach(function (k) { o[k] = c[k]; }); o.contract = conBy[c.id]; return o; }); } catch (eCon) { console.error('contracts meta: ' + eCon); }
  var channels = readSheet(SHEETS.CHANNELS);
  var cities = readSheet(SHEETS.CITIES);
  // the inventory items the branches count (LPG Task 1b)
  var stockItems = readSheet(SHEETS.STOCK_ITEMS);
  var users = readSheet(SHEETS.USERS).map(publicUser_);

  // what a unit costs the company is not a driver's, a counter worker's or a collector's to read
  if (['driver', 'branch_worker', 'collector'].indexOf(user.role) >= 0) {
    products = products.map(function (p) { var o = {}; safeOwnKeys_(p).forEach(function (k) { if (k !== 'unitCost' && k !== 'emptyCost') o[k] = p[k]; }); return o; });
    stockItems = stockItems.map(function (s) { var o = {}; safeOwnKeys_(s).forEach(function (k) { if (k !== 'unitCost' && k !== 'gasCost' && k !== 'cylinderCost') o[k] = s[k]; }); return o; });
  }
  // whether someone has two-factor sign-in is theirs and the admin's to know (2026-12-10)
  if (user.role !== 'admin') users.forEach(function (u) { if (u.id !== user.id) delete u.twofaOn; });
  if (isCompanyWide_(user.role) && user.role !== 'admin' && user.role !== 'finance') {
    // the deputy, the accountant and operations see people, not their sign-in
    // names or iqama numbers (security review 2026-10-04)
    pos = pos.map(function (p) { var o = {}; safeOwnKeys_(p).forEach(function (k) { if (k !== 'holderIqama') o[k] = k === 'trail' ? trailPlain_(p[k]) : p[k]; }); return o; });
    cars = cars.map(function (x) { return x.trail ? trCopy_(x, { trail: trailPlain_(x.trail) }) : x; });
    users = users.map(function (u) { var o = {}; safeOwnKeys_(u).forEach(function (k) { if (k !== 'email' && k !== 'iqamaId' && k !== 'phone') o[k] = u[k]; }); return o; });
  }
  if (!isCompanyWide_(user.role)) {
    // holders' iqama numbers are private, and they are sign-in names
    pos = pos.map(function (p) { var o = {}; safeOwnKeys_(p).forEach(function (k) { if (k !== 'holderIqama') o[k] = k === 'trail' ? trailPlain_(p[k]) : p[k]; }); return o; });
    cars = cars.map(function (x) { return x.trail ? trCopy_(x, { trail: trailPlain_(x.trail) }) : x; });
    customers = customers.map(function (c) { return { id: c.id, code: c.code, name: c.name, city: c.city, active: c.active, deliveryFees: metaRates_(c.deliveryFees), commissions: metaRates_(c.commissions), creditLimit: c.creditLimit != null ? c.creditLimit : null, contract: c.contract || null, companyId: c.companyId || null, branchName: c.branchName || '' }; });
    // non-admins get every row (ids needed for pickers/labels) but only the
    // safe columns per the reference app's rule: restrict fields, not rows.
    users = users.map(function (u) {
      return { id: u.id, code: u.code || null, name: u.name, role: u.role, locationId: u.locationId, clusterId: u.clusterId, active: u.active !== false };
    });
  }

  // area switching (2026-10-06): the areas an area manager runs, and the one he is
  // working in. The other areas keep their names but not his name as manager, so
  // every screen that asks "my area" sees the one he picked.
  var myAreas, activeAreaId = null;
  if (user.role === 'cluster_manager') {
    activeAreaId = activeAreaOf_(user.id);
    myAreas = clusters.filter(function (c) { return c.clusterManagerUserId === user.id; }).map(function (c) {
      var locs = locations.filter(function (l) { return l.clusterId === c.id; });
      var cols = Object.create(null), cities = Object.create(null);
      locs.forEach(function (l) { if (l.collectorUserId) cols[l.collectorUserId] = 1; if (l.city) cities[l.city] = 1; });
      return { id: c.id, code: c.code || '', name: c.name || '', branches: locs.length, collectors: Object.keys(cols).length, cities: Object.keys(cities), locIds: locs.map(function (l) { return l.id; }) };
    });
    // the switcher's picture of each area (2026-10-09): sales of the last 7 days,
    // days not handed over yet, and requests waiting or returned. Only for a manager
    // with two areas or more, so nobody else pays for the read.
    if (myAreas.length > 1) {
      var today = todayRiyadh_(), days = [];
      for (var di = 6; di >= 0; di--) days.push(Utilities.formatDate(new Date(new Date(today + 'T12:00:00Z').getTime() - di * 86400000), 'Asia/Riyadh', 'yyyy-MM-dd'));
      var areaOfLoc = Object.create(null), st = Object.create(null);
      myAreas.forEach(function (a) { a.locIds.forEach(function (id) { areaOfLoc[id] = a.id; }); st[a.id] = { last7: [0, 0, 0, 0, 0, 0, 0], open: 0, waiting: 0, returned: 0 }; });
      var openSubs = Object.create(null);
      readSheet(SHEETS.ENTRIES).forEach(function (e) {
        var aid = areaOfLoc[e.locationId]; if (!aid || e.voided) return;
        var di2 = days.indexOf(e.date); if (di2 >= 0) st[aid].last7[di2] += Number(e.cashSales || 0) + Number(e.posSales || 0);
        if (!e.consumedBy) { var k = aid + '|' + (e.submissionId || e.id); if (!openSubs[k]) { openSubs[k] = 1; st[aid].open++; } }
      });
      readSheet(SHEETS.HANDOFFS).forEach(function (h) {
        var aid = h.locationId ? areaOfLoc[h.locationId] : (h.clusterId && st[h.clusterId] ? h.clusterId : null); if (!aid) return;
        if (h.kind !== 'cluster_to_collector') return;
        if (h.status === 'pending_deputy' || h.status === 'pending') st[aid].waiting++;
        else if (h.status === 'returned' && !h.resubmittedAs && !h.supersededBy) st[aid].returned++;
      });
      myAreas.forEach(function (a) { var s = st[a.id]; s.last7 = s.last7.map(function (v) { return Math.round(v * 100) / 100; }); s.today = s.last7[6]; s.days = days; a.stats = s; });
    }
    myAreas.forEach(function (a) { delete a.locIds; });
    if (activeAreaId) clusters = clusters.map(function (c) {
      if (c.clusterManagerUserId !== user.id || c.id === activeAreaId) return c;
      var o = {}; safeOwnKeys_(c).forEach(function (k) { if (k !== 'clusterManagerUserId') o[k] = c[k]; }); o.otherArea = true; return o;
    });
  }
  // the cost catalogue rides along for the people who read costs
  var costTypes = costCanRead_(user) ? readSheet(SHEETS.COST_TYPES) : undefined;
  return {
    ok: true, costTypes: costTypes, myAreas: myAreas, activeAreaId: activeAreaId,
    locations: locations, stores: stores, cars: cars, pos: pos,
    clusters: clusters, zones: zones, products: products, stockItems: stockItems, users: users,
    incomeItems: incomeItems, expenseItems: expenseItems, customers: customers, customerCompanies: ccMetaSafe_(user), cities: cities, channels: channels,
    translations: metaTranslations_(user),
    // the admin's permissions table, so menus and buttons follow what the server allows (2026-12-11)
    perms: permMeta_(user),
    config: { vatRate: vatRate_(), vatHistory: vatHistory_(), staleThresholdHours: staleThresholdHours_(), heldThresholdHours: heldThresholdHours_(), secondApprovalThreshold: secondApprovalThreshold_(), receiptDiffLimit: receiptDiffLimit_(), blindReceipt: blindReceipt_(), areaManagerBulkUploadEnabled: areaManagerBulkUploadEnabled_(), branchDayFrom: branchDayFrom_(), branchDayStores: branchDayStores_(), purchasePlan: planOn_(), planWeather: planWxOn_(), posSalesEnabled: posSalesEnabled_(), salesIncludeVat: salesIncludeVat_(), costIncludeVat: costIncludesVat_(), invControls: config_().invControls !== false, discountLimit: Number(config_().discountLimit || 0), invValuation: config_().invValuation || 'average', company: companyProfile_(), liveLocked: config_().liveLocked === true, liveLockedAt: config_().liveLockedAt || null, stockItemsLive: stockItemsLive_(), push: pushPublic_(), quotesContracts: true, customerCompanies: true }
  };
}

// ---------- Archiving a date range of transactions (2026-10-08) ----------
// The user: archive any date range of transactions, all of them, and remove every
// impact they have. Asked and answered the same day:
// - everything in the range: day entries and the handovers, deposits and area batches
//   that carry them, stock movements, customer payments, bank-statement lines and
//   risk items. The audit trail stays, and records what was done.
// - a handover that also carries days outside the range takes those days with it
//   (the whole chain moves, never half a handover); the preview lists them first.
// - reversible: every row goes to `archived_rows` under its run, and a restore puts
//   the run back as it was.
// - a customer tax invoice on an archived day stops the run: an issued invoice does
//   not vanish from the books.
// Removing the rows is what removes their impact: every report, balance, stock
// figure and statement is worked out from these sheets. The only rows changed in
// place are the ones that point across the edge: a bank line kept outside the
// range that matched an archived deposit (unmatched), and a deposit kept that a
// bank line in the range had matched (unreconciled). Their earlier state is kept
// with the run, so a restore puts them back too.
//
// Review, same day (the order matters): the copies and the run are written FIRST
// (status 'archiving'), then the edge rows are changed, then the rows are taken out,
// and only then is the run marked 'archived'. A run cut short by a time limit or an
// error leaves every row either still in its sheet or safely copied, and a restore
// of an 'archiving' run puts back whatever was taken. No cell is written over the
// sheet limit: the run is refused before anything moves.
var ARCH_CELL_MAX_ = 48000;
var ARCHIVE_DATED_ = [
  { sheet: SHEETS.INV_MOVES, date: function (r) { return archDay_(r.date); } },
  { sheet: SHEETS.CUSTOMER_PAYMENTS, date: function (r) { return archDay_(r.date); } },
  { sheet: SHEETS.BANK_LINES, date: function (r) { return archDay_(r.date); } },
  { sheet: SHEETS.RISK_ITEMS, date: function (r) { return archDay_(r.createdAt); } }
];
// a day as yyyy-mm-dd: ISO dates and times (Riyadh day), and dd/mm/yyyy as banks print it
function archDay_(v) {
  if (v == null || v === '') return '';
  var s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  var m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(s);
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  var d = v instanceof Date ? v : new Date(s);
  if (isNaN(d.getTime())) return s.slice(0, 10);
  return Utilities.formatDate(d, 'Asia/Riyadh', 'yyyy-MM-dd');
}
// The whole chain the range touches: entries dated in it, handovers and batches made
// in it, and everything linked to those, up and down, until nothing new turns up.
function archClosure_(from, to) {
  var entries = readSheet(SHEETS.ENTRIES), handoffs = readSheet(SHEETS.HANDOFFS), batches = readSheet(SHEETS.AREA_BULK_BATCHES);
  var eById = Object.create(null), hById = Object.create(null), bById = Object.create(null);
  var bySub = Object.create(null), eByConsumer = Object.create(null), eByBatch = Object.create(null);
  var hBySrcEntry = Object.create(null), hBySrcH = Object.create(null), hByConsumer = Object.create(null), bByResult = Object.create(null);
  function push(map, k, v) { if (k) (map[k] = map[k] || []).push(v); }
  entries.forEach(function (e) { eById[e.id] = e; push(bySub, e.submissionId, e); push(eByConsumer, e.consumedBy, e); push(eByBatch, e.batchId, e); });
  handoffs.forEach(function (h) {
    hById[h.id] = h; push(hByConsumer, h.consumedBy, h);
    (h.sourceEntryIds || []).forEach(function (id) { push(hBySrcEntry, id, h); });
    (h.sourceHandoffIds || []).forEach(function (id) { push(hBySrcH, id, h); });
  });
  batches.forEach(function (b) { bById[b.id] = b; (b.resultHandoffIds || []).forEach(function (id) { push(bByResult, id, b); }); });
  var E = Object.create(null), H = Object.create(null), B = Object.create(null), queue = [], qi = 0;
  function inR(d) { return d && d >= from && d <= to; }
  function addE(x) { if (x && !E[x.id]) { E[x.id] = x; queue.push(['e', x]); } }
  function addH(x) { if (x && !H[x.id]) { H[x.id] = x; queue.push(['h', x]); } }
  function addB(x) { if (x && !B[x.id]) { B[x.id] = x; queue.push(['b', x]); } }
  function addId(id) { if (!id) return; if (hById[id]) addH(hById[id]); else if (bById[id]) addB(bById[id]); else if (eById[id]) addE(eById[id]); }
  entries.forEach(function (e) { if (inR(archDay_(e.date))) addE(e); });
  handoffs.forEach(function (h) { if (inR(archDay_(h.createdAt))) addH(h); });
  batches.forEach(function (b) { if (inR(archDay_(b.createdAt || b.uploadedAt))) addB(b); });
  while (qi < queue.length) {
    var it = queue[qi++], x = it[1];
    if (it[0] === 'e') {
      addId(x.consumedBy); addId(x.batchId);
      (bySub[x.submissionId] || []).forEach(addE);           // a day goes whole
      (hBySrcEntry[x.id] || []).forEach(addH);               // its handover or direct deposit
    } else if (it[0] === 'h') {
      (x.sourceEntryIds || []).forEach(function (id) { addE(eById[id]); });
      (x.sourceHandoffIds || []).forEach(function (id) { addH(hById[id]); });
      addId(x.consumedBy); addId(x.resubmitOf); addId(x.resubmittedAs); addId(x.supersededBy);
      (hBySrcH[x.id] || []).forEach(addH); (hByConsumer[x.id] || []).forEach(addH);
      (eByConsumer[x.id] || []).forEach(addE); (bByResult[x.id] || []).forEach(addB);
    } else {
      (x.entryIds || []).forEach(function (id) { addE(eById[id]); });
      (x.history || []).forEach(function (v) { (v && v.entryIds || []).forEach(function (id) { addE(eById[id]); }); });
      (x.resultHandoffIds || []).forEach(function (id) { addH(hById[id]); });
      addId(x.resubmitOf); addId(x.resubmittedAs);
      (eByBatch[x.id] || []).forEach(addE); (eByConsumer[x.id] || []).forEach(addE);
    }
  }
  return { E: E, H: H, B: B };
}
// Everything one run would take, and what it would change in place. No write.
function archPlan_(from, to) {
  var cl = archClosure_(from, to), take = Object.create(null), patches = [];
  take[SHEETS.ENTRIES] = Object.keys(cl.E); take[SHEETS.HANDOFFS] = Object.keys(cl.H); take[SHEETS.AREA_BULK_BATCHES] = Object.keys(cl.B);
  var stockWarn = { openings: 0, counts: 0 };
  ARCHIVE_DATED_.forEach(function (d) {
    var all = readSheet(d.sheet), picked = Object.create(null);
    all.forEach(function (r) { var x = d.date(r); if (x && x >= from && x <= to) picked[r.id] = r; });
    if (d.sheet === SHEETS.INV_MOVES) {
      // a stock transfer is one movement in two places: both sides go together; a
      // customer's cylinder deposit takes its later returns with it, or what he holds
      // would go below zero
      var links = Object.create(null), deps = [];
      Object.keys(picked).forEach(function (id) { var m = picked[id]; if (m.linkId) links[m.linkId] = 1; if (m.kind === 'deposit_out' && m.customerId) deps.push(m); });
      all.forEach(function (m) {
        if (m.linkId && links[m.linkId]) picked[m.id] = m;
        if (m.kind === 'deposit_return' && deps.some(function (o) { return o.customerId === m.customerId && o.locationId === m.locationId && String(o.stockItemId || o.productId || '') === String(m.stockItemId || m.productId || '') && String(m.date) >= String(o.date); })) picked[m.id] = m;
      });
      Object.keys(picked).forEach(function (id) { var m = picked[id]; if (m.voided) return; if (m.kind === 'opening') stockWarn.openings++; if (m.kind === 'count_gain' || m.kind === 'count_loss') stockWarn.counts++; });
    }
    take[d.sheet] = Object.keys(picked);
  });
  var gone = Object.create(null); Object.keys(take).forEach(function (s) { take[s].forEach(function (id) { gone[id] = true; }); });
  // the edge: a kept bank line on an archived deposit, a kept deposit on an archived bank line
  readSheet(SHEETS.BANK_LINES).forEach(function (l) { if (!gone[l.id] && l.matchedHandoffId && gone[l.matchedHandoffId]) patches.push({ sheet: SHEETS.BANK_LINES, row: l }); });
  readSheet(SHEETS.HANDOFFS).forEach(function (h) { if (!gone[h.id] && h.reconciledLineId && gone[h.reconciledLineId]) patches.push({ sheet: SHEETS.HANDOFFS, row: h }); });
  // a tax invoice on an archived day, or issued in the range, stops the run
  var invoices = readSheet(SHEETS.SALES_INVOICES).filter(function (v) {
    var d = archDay_(v.issueDate || v.createdAt);
    return (v.sourceEntryIds || []).some(function (id) { return gone[id]; }) || (d >= from && d <= to);
  }).map(function (v) { return { id: v.id, no: v.txNo || '', date: v.issueDate || '', customerId: v.customerId || null, kind: v.kind || 'invoice' }; });
  // what the preview shows: counts, money, open handovers and the days outside the range
  var ents = Object.keys(cl.E).map(function (id) { return cl.E[id]; });
  var live = ents.filter(function (e) { return !e.voided; });
  var outside = Object.create(null);
  ents.forEach(function (e) { var d = archDay_(e.date); if (!(d >= from && d <= to)) { var k = d + '|' + (e.locationId || ''); outside[k] = outside[k] || { date: d, locationId: e.locationId || null, rows: 0 }; outside[k].rows++; } });
  var hs = Object.keys(cl.H).map(function (id) { return cl.H[id]; });
  var bs = Object.keys(cl.B).map(function (id) { return cl.B[id]; });
  var net = live.length ? computeNet_(live) : { netCashOwed: 0 };
  var counts = {}, total = 0; Object.keys(take).forEach(function (s) { counts[s] = take[s].length; total += take[s].length; });
  return {
    take: take, patches: patches, invoices: invoices, counts: counts, total: total, stockWarn: stockWarn,
    money: {
      sales: Math.round(live.reduce(function (a, e) { return a + Number(e.cashSales || 0) + Number(e.posSales || 0); }, 0) * 100) / 100,
      net: Math.round(Number(net.netCashOwed || 0) * 100) / 100,
      deposited: Math.round(hs.filter(function (h) { return h.kind === 'deposit' && h.status !== 'voided'; }).reduce(function (a, h) { return a + Number(h.amount || 0); }, 0) * 100) / 100
    },
    // open handovers, and area batches still waiting for the deputy
    openHandoffs: hs.filter(function (h) { return ['pending', 'pending_deputy', 'disputed'].indexOf(h.status) >= 0; }).length +
      bs.filter(function (b) { return ['pending_deputy', 'approving'].indexOf(b.status) >= 0; }).length,
    outside: Object.keys(outside).sort().map(function (k) { return outside[k]; }),
    days: Object.keys(live.reduce(function (a, e) { a[archDay_(e.date)] = 1; return a; }, {})).length
  };
}
// The raw rows of a sheet for some ids, exactly as stored, every column. No write.
function archReadRows_(name, ids) {
  var want = Object.create(null); ids.forEach(function (id) { want[id] = true; });
  var sh = sheet_(name), last = sh.getLastRow();
  if (last < 2 || !ids.length) return [];
  var w = Math.max(3, sh.getLastColumn ? sh.getLastColumn() : 3);
  return sh.getRange(2, 1, last - 1, w).getValues().filter(function (v) { return v[0] && want[v[0]]; });
}
// Rows out of a sheet in one read and one write, under the caller's lock: the kept
// rows move up, every column with them, and the freed rows at the end are blanked
// (readSheet skips a row without an id). A row with no id but something in it stays.
function archTakeRows_(name, ids) {
  var want = Object.create(null); ids.forEach(function (id) { want[id] = true; });
  var sh = sheet_(name), last = sh.getLastRow();
  if (last < 2 || !ids.length) return 0;
  var w = Math.max(3, sh.getLastColumn ? sh.getLastColumn() : 3);
  var rng = sh.getRange(2, 1, last - 1, w), vals = rng.getValues(), keep = [], n = 0;
  vals.forEach(function (v) { if (v[0] && want[v[0]]) n++; else if (v.some(function (c) { return c !== '' && c != null; })) keep.push(v); });
  if (!n) return 0;
  var blank = []; for (var i = 0; i < w; i++) blank.push('');
  var out = keep.slice(); while (out.length < vals.length) out.push(blank.slice());
  rng.setValues(out);
  bumpVersion_(name);
  return n;
}
// Raw rows back at the end of a sheet, exactly as they were stored.
function archPutRows_(name, vals) {
  if (!vals.length) return;
  var sh = sheet_(name), last = sh.getLastRow(), w = 3;
  vals.forEach(function (v) { w = Math.max(w, v.length); });
  vals = vals.map(function (v) { var r = v.slice(); while (r.length < w) r.push(''); return r; });
  // the first free row: the blanks a take left at the end are reused
  var first = 2;
  if (last >= 2) { var col = sh.getRange(2, 1, last - 1, w).getValues(); for (var i = col.length - 1; i >= 0; i--) { if (col[i].some(function (c) { return c !== '' && c != null; })) { first = i + 3; break; } } }
  if (sh.getMaxRows && first + vals.length - 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), first + vals.length - 1 - sh.getMaxRows());
  sh.getRange(first, 1, vals.length, w).setValues(vals);
  bumpVersion_(name);
}
function archRangeOk_(from, to) {
  if (!invDateOk_(from) || !invDateOk_(to)) return 'invalid_date';
  if (from > to) return 'invalid_period';
  return null;
}
function archCell_(v) { return v instanceof Date ? v.toISOString() : v; }
function actionArchiveRange_(req, user, previewOnly) {
  if (ARCHIVE_OFF_) return { ok: false, error: 'archiving_disabled' };
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var from = String(req.dateFrom || ''), to = String(req.dateTo || '');
  var bad = archRangeOk_(from, to); if (bad) return { ok: false, error: bad };
  if (previewOnly) {
    var pv = archPlan_(from, to);
    return { ok: true, preview: { counts: pv.counts, total: pv.total, money: pv.money, openHandoffs: pv.openHandoffs, outside: pv.outside, days: pv.days, invoices: pv.invoices, patches: pv.patches.length, stockWarn: pv.stockWarn } };
  }
  // a word the caller types, and why
  if (String(req.confirm || '') !== 'ARCHIVE') return { ok: false, error: 'confirm_required' };
  var reason = String(req.reason || '').trim().slice(0, 500);
  if (!reason) return { ok: false, error: 'reason_required' };
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    freshenExec_();
    var plan = archPlan_(from, to);
    if (plan.invoices.length) return { ok: false, error: 'archive_has_invoices', invoices: plan.invoices };
    // the days outside the range move only when the person saw them and said so
    if (plan.outside.length && req.acceptOutside !== true) return { ok: false, error: 'archive_outside_days', outside: plan.outside };
    if (!plan.total) return { ok: false, error: 'archive_nothing' };
    // what the person saw in the preview must still be what moves
    if (req.expectTotal != null && Number(req.expectTotal) !== plan.total) return { ok: false, error: 'archive_changed', total: plan.total };
    var runId = Utilities.getUuid(), at = new Date().toISOString(), rows = [];
    Object.keys(plan.take).forEach(function (s) {
      archReadRows_(s, plan.take[s]).forEach(function (v) {
        rows.push({ id: Utilities.getUuid(), runId: runId, kind: 'row', sheet: s, rowId: v[0], data: String(v[1]), rowAt: archCell_(v[2]), extra: v.length > 3 ? v.slice(3).map(archCell_) : null });
      });
    });
    // the edge rows' state before the change, kept as copies like the rows
    plan.patches.forEach(function (p) { rows.push({ id: Utilities.getUuid(), runId: runId, kind: 'patch', sheet: p.sheet, rowId: p.row.id, data: JSON.stringify(p.row), rowAt: p.row.updatedAt || '' }); });
    // nothing is written when any copy would pass the sheet's cell limit
    var big = rows.filter(function (r) { return JSON.stringify(r).length > ARCH_CELL_MAX_; });
    if (big.length) return { ok: false, error: 'archive_row_too_large', rows: big.slice(0, 20).map(function (r) { return { sheet: r.sheet, id: r.rowId }; }) };
    var counts = {}; Object.keys(plan.take).forEach(function (s) { counts[s] = plan.take[s].length; });
    var run = { id: runId, dateFrom: from, dateTo: to, reason: reason, by: user.id, at: at, status: 'archiving', counts: counts,
      rows: rows.filter(function (r) { return r.kind === 'row'; }).length, money: plan.money, outside: plan.outside.slice(0, 200), outsideTotal: plan.outside.length,
      patches: plan.patches.map(function (p) { return { sheet: p.sheet, id: p.row.id, afterAt: null }; }) };
    // 1. the copies and the run, before anything moves
    costAppendMany_(SHEETS.ARCHIVED_ROWS, rows);
    writeRow(SHEETS.ARCHIVE_RUNS, run);
    // 2. the edge rows
    plan.patches.forEach(function (p, i) {
      var r = p.row;
      if (p.sheet === SHEETS.BANK_LINES) { r.status = 'unmatched'; r.matchedHandoffId = null; r.matchedAt = null; r.matchedBy = null; }
      else { r.reconciled = false; r.reconciledAt = null; r.reconciledLineId = null; }
      r.archiveRunId = runId;
      run.patches[i].afterAt = writeRow(p.sheet, r).updatedAt;
    });
    // 3. the rows themselves
    Object.keys(plan.take).forEach(function (s) { archTakeRows_(s, plan.take[s]); });
    // 4. done
    run.status = 'archived';
    run = writeRow(SHEETS.ARCHIVE_RUNS, run);
    logAudit_('archive_range', user.id, runId + ' ' + from + '..' + to + ' ' + Object.keys(counts).map(function (s) { return s + ':' + counts[s]; }).join(', ') + ' (' + reason + ')');
    return { ok: true, run: archRunView_(run) };
  } finally { try { lock.releaseLock(); } catch (e) {} }
}
function archRunView_(r) {
  return { id: r.id, dateFrom: r.dateFrom, dateTo: r.dateTo, reason: r.reason, by: r.by, at: r.at, status: r.status, counts: r.counts, rows: r.rows,
    money: r.money, outside: r.outside || [], restoredBy: r.restoredBy || null, restoredAt: r.restoredAt || null, patches: (r.patches || []).length,
    purgedBy: r.purgedBy || null, purgedAt: r.purgedAt || null };
}
// ---------- Archives deleted for good (2026-10-29) ----------
// The user: the transactions archived before are not needed any more, delete them
// permanently. Both kinds go: the date-range runs (their copies in archived_rows, which
// the Restore button could put back) and the tabs the old "fresh test round" renamed to
// <sheet>_archive_<stamp>. The screen downloads a backup first (archiveBackupList and
// archiveBackupPart, read-only), and the delete asks for the word DELETE and for the
// backup to have been taken. Live sheets, users and master data are never touched. The
// date-range run headers stay, marked 'purged' (old rounds' own copies of archive_runs go
// with their tabs);
// the audit trail keeps one line with everything removed. A run still 'archiving' (cut
// short) stops it: its copies are the only way back for what it took.
var ARCH_TAB_RE_ = /_archive_\d{4}-\d{2}-\d{2}_\d{6}(_\d+)?$/;
var ARCH_PART_MAX_ = 1500;
function archOldTabs_() {
  return spreadsheet_().getSheets().filter(function (s) { return ARCH_TAB_RE_.test(String(s.getName())); });
}
function archTabRows_(sh) { return Math.max(0, sh.getLastRow() - 1); }
function actionArchiveBackupList_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var tabs = archOldTabs_().map(function (s) { return { name: s.getName(), rows: archTabRows_(s) }; });
  var runs = readSheet(SHEETS.ARCHIVE_RUNS).filter(function (r) { return r.status === 'archived' || r.status === 'archiving'; });
  var copies = readSheet(SHEETS.ARCHIVED_ROWS), inside = { entries: 0, handoffs: 0, deposits: 0, deposited: 0, from: '', to: '' };
  copies.forEach(function (c) {
    if (c.kind === 'patch' || (c.sheet !== SHEETS.ENTRIES && c.sheet !== SHEETS.HANDOFFS)) return;
    var o; try { o = JSON.parse(c.data); } catch (e) { return; }
    if (c.sheet === SHEETS.ENTRIES) {
      inside.entries++;
      var d = archDay_(o.date);
      if (d && (!inside.from || d < inside.from)) inside.from = d;
      if (d && d > inside.to) inside.to = d;
    } else if (o.kind === 'deposit' && o.status !== 'voided') { inside.deposits++; inside.deposited += Number(o.amount || 0); }
    else inside.handoffs++;
  });
  inside.deposited = Math.round(inside.deposited * 100) / 100;
  return { ok: true, tabs: tabs, runs: runs.map(archRunView_), archivedRows: copies.length, inside: inside };
}
// One page of the backup: the archived copies, or one old tab, as {id, at, data} rows.
function actionArchiveBackupPart_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var from = Math.max(0, Math.floor(Number(req.offset) || 0)), out = [], total = 0;
  if (req.tab === '__archived_rows__') {
    var all = readSheet(SHEETS.ARCHIVED_ROWS);
    total = all.length;
    out = all.slice(from, from + ARCH_PART_MAX_).map(function (r) { return { id: r.id, at: r.updatedAt || r.at || '', data: r }; });
  } else {
    var sh = archOldTabs_().filter(function (s) { return s.getName() === String(req.tab || ''); })[0];
    if (!sh) return { ok: false, error: 'not_found' };
    total = archTabRows_(sh);
    var n = Math.min(ARCH_PART_MAX_, total - from), w = Math.max(3, sh.getLastColumn ? sh.getLastColumn() : 3);
    if (n > 0) out = sh.getRange(2 + from, 1, n, w).getValues().map(function (v) {
      v = v.map(archCell_);
      var d = null; try { d = JSON.parse(v[1]); } catch (e) { d = null; }
      // the cells exactly as stored, and the record read from them
      return { id: String(v[0] == null ? '' : v[0]), at: String(v[2] == null ? '' : v[2]), data: d, cells: v };
    });
  }
  return { ok: true, rows: out, total: total, next: from + out.length < total ? from + out.length : null };
}
function actionArchivePurge_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  if (String(req.confirm || '') !== 'DELETE') return { ok: false, error: 'confirm_required' };
  if (req.backupTaken !== true) return { ok: false, error: 'backup_required' };
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    freshenExec_();
    var runs = readSheet(SHEETS.ARCHIVE_RUNS);
    if (runs.some(function (r) { return r.status === 'archiving'; })) return { ok: false, error: 'archive_busy' };
    var ss = spreadsheet_(), gone = [], copies = 0;
    archOldTabs_().forEach(function (s) { gone.push(s.getName() + ':' + archTabRows_(s)); ss.deleteSheet(s); });
    var copyTab = ss.getSheetByName(SHEETS.ARCHIVED_ROWS);
    if (copyTab) {
      copies = archTabRows_(copyTab);
      // the tab goes whole; sheet_() makes it again, empty, the next time an archive is made
      if (copies) ss.deleteSheet(copyTab);
      delete exec_().sheets[SHEETS.ARCHIVED_ROWS];
      bumpVersion_(SHEETS.ARCHIVED_ROWS);
    }
    var at = new Date().toISOString(), purged = 0;
    runs.forEach(function (r) {
      if (r.status !== 'archived') return;
      r.status = 'purged'; r.purgedAt = at; r.purgedBy = user.id; writeRow(SHEETS.ARCHIVE_RUNS, r); purged++;
    });
    logAudit_('archive_purge', user.id, 'runs ' + purged + ', copies ' + copies + (gone.length ? ', tabs ' + gone.join(', ') : ''));
    return { ok: true, purgedRuns: purged, deletedCopies: copies, deletedTabs: gone.length };
  } finally { try { lock.releaseLock(); } catch (e) {} }
}
// ---------- Where a transaction number is (2026-10-30) ----------
// The one place that answers "this number is gone": the live rows, the archived copies
// with the run that took them, the old archive tabs, and the audit trail of what it found.
// Read-only.
function traceView_(sheet, o) {
  return { sheet: sheet, id: o.id, txNo: o.txNo || '', kind: o.kind || '', status: o.status || '', date: o.date || o.handoffDate || '', amount: sheet === SHEETS.ENTRIES ? entrySalesTotal_(o) : Number(o.amount || 0),
    voided: !!o.voided, voidReason: o.voidReason || '', voidedBy: o.voidedBy || null, voidedAt: o.voidedAt || null, locationId: o.locationId || null, by: o.enteredBy || o.fromUserId || null };
}
function actionTraceNumber_(req, user) {
  requireManager_(user);
  var no = String(req.no || '').trim().toUpperCase();
  if (!no) return { ok: false, error: 'invalid_input' };
  var sheets = [SHEETS.HANDOFFS].concat(Object.keys(TX_PREFIX_)), live = [], ids = {}, needle = '"txNo":"' + no + '"';
  sheets.forEach(function (s) {
    readSheet(s).forEach(function (r) { if (String(r.txNo || '').toUpperCase() === no) { live.push(traceView_(s, r)); ids[r.id] = 1; } });
  });
  // a transfer lives on the car and the machines it moved
  if (/^TRF-/.test(no)) [['car', SHEETS.CARS], ['pos', SHEETS.POS]].forEach(function (k) {
    readSheet(k[1]).forEach(function (x) { (x.trail || []).forEach(function (r) { if (trRef_(r, no)) { live.push({ sheet: k[1], id: x.id, txNo: no, kind: 'transfer', status: '', date: r.from || '', amount: 0, voided: false, voidReason: '', voidedBy: null, voidedAt: null, locationId: x.locationId || null, by: r.by || null, code: x.code || '' }); ids[x.id] = 1; } }); });
  });
  var runs = {}, archived = [];
  readSheet(SHEETS.ARCHIVE_RUNS).forEach(function (r) { runs[r.id] = r; });
  readSheet(SHEETS.ARCHIVED_ROWS).forEach(function (c) {
    if (c.kind === 'patch' || String(c.data).indexOf(needle) < 0) return;
    var o; try { o = JSON.parse(c.data); } catch (e) { return; }
    var v = traceView_(c.sheet, o); v.run = runs[c.runId] ? archRunView_(runs[c.runId]) : null;
    archived.push(v); ids[c.rowId] = 1;
  });
  var tabs = [];
  archOldTabs_().forEach(function (s) {
    var n = archTabRows_(s);
    if (!n) return;
    var hit = s.getRange(2, 1, n, 2).getValues().some(function (v) { return String(v[1]).indexOf(needle) >= 0; });
    if (hit) tabs.push(s.getName());
  });
  var keys = Object.keys(ids).concat([no]);
  var audit = readSheet(SHEETS.AUDIT).filter(function (a) { var d = String(a.detail || ''); return keys.some(function (k) { return d.indexOf(k) >= 0; }); }).slice(-50).map(function (a) { return { action: a.action, at: a.at, userId: a.userId, detail: a.detail }; });
  var m = /^([A-Z]+)-(\d{4})-(\d+)$/.exec(no), issued = null;
  if (m) issued = Number(scriptProps_()['TXSEQ_' + m[1] + '_' + m[2]] || 0) >= Number(m[3]);
  return { ok: true, no: no, live: live, archived: archived, tabs: tabs, audit: audit, issued: issued };
}
function actionListArchiveRuns_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  return { ok: true, runs: readSheet(SHEETS.ARCHIVE_RUNS).sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); }).map(archRunView_) };
}
// A run back as it was: its rows return to their sheets, and the edge rows get their
// earlier state back when nobody has changed them since. A day, bank line, payment or
// stock opening entered again meanwhile is listed first: restoring would count it twice.
function actionArchiveRestore_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  if (String(req.confirm || '') !== 'RESTORE') return { ok: false, error: 'confirm_required' };
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    freshenExec_();
    var run = getById_(SHEETS.ARCHIVE_RUNS, req.id);
    if (!run) return { ok: false, error: 'not_found' };
    // a run cut short ('archiving') is restored too: whatever it took comes back
    if (run.status === 'purged') return { ok: false, error: 'archive_purged' };
    if (run.status !== 'archived' && run.status !== 'archiving') return { ok: false, error: 'already_restored' };
    var copies = readSheet(SHEETS.ARCHIVED_ROWS).filter(function (r) { return r.runId === run.id; });
    var rows = copies.filter(function (r) { return r.kind !== 'patch'; }), patchCopy = Object.create(null);
    copies.forEach(function (r) { if (r.kind === 'patch') patchCopy[r.sheet + '|' + r.rowId] = r; });
    var bySheet = Object.create(null);
    rows.forEach(function (r) { (bySheet[r.sheet] = bySheet[r.sheet] || []).push(r); });
    function parsed(list) { return (list || []).map(function (r) { try { return JSON.parse(r.data); } catch (x) { return null; } }).filter(Boolean); }
    // what was entered again since: the same branch day, bank line, customer payment, stock opening or imported sheet day
    var clash = Object.create(null);
    function keysOf(sheet, o) {
      if (o.voided) return [];
      if (sheet === SHEETS.ENTRIES) return [o.sourceType + '|' + o.sourceId + '|' + archDay_(o.date)];
      if (sheet === SHEETS.BANK_LINES) return ['b|' + archDay_(o.date) + '|' + Number(o.amount || 0) + '|' + String(o.reference || '')];
      if (sheet === SHEETS.CUSTOMER_PAYMENTS) return ['p|' + o.customerId + '|' + archDay_(o.date) + '|' + Number(o.amount || 0) + '|' + String(o.ref || '')];
      if (sheet === SHEETS.INV_MOVES) { var k = []; if (o.kind === 'opening') k.push('o|' + o.locationId + '|' + (o.stockItemId || o.productId || '') + '|' + (o.state || '')); if (o.importRef) k.push('i|' + o.locationId + '|' + o.importRef); return k; }
      return [];
    }
    [SHEETS.ENTRIES, SHEETS.BANK_LINES, SHEETS.CUSTOMER_PAYMENTS, SHEETS.INV_MOVES].forEach(function (s) {
      var mine = Object.create(null);
      parsed(bySheet[s]).forEach(function (o) { keysOf(s, o).forEach(function (k) { mine[k] = { date: archDay_(o.date), locationId: o.locationId || null }; }); });
      if (!Object.keys(mine).length) return;
      var archivedIds = Object.create(null); (bySheet[s] || []).forEach(function (r) { archivedIds[r.rowId] = true; });
      readSheet(s).forEach(function (o) { if (archivedIds[o.id]) return; keysOf(s, o).forEach(function (k) { if (mine[k]) clash[s + '#' + k] = mine[k]; }); });
    });
    // a day can hold several entries, so this cannot tell a re-entry from a second
    // entry: the clashes are listed, and the restore goes ahead only when the admin says so
    if (Object.keys(clash).length && req.acceptConflicts !== true) return { ok: false, error: 'restore_conflict', days: Object.keys(clash).map(function (k) { return clash[k]; }) };
    // a row already back (or never taken, in a run cut short) is not written twice
    var restored = {};
    Object.keys(bySheet).forEach(function (s) {
      var have = Object.create(null); readSheet(s).forEach(function (x) { have[x.id] = true; });
      var vals = bySheet[s].filter(function (r) { return !have[r.rowId]; }).map(function (r) { return [r.rowId, r.data, r.rowAt || new Date().toISOString()].concat(r.extra || []); });
      archPutRows_(s, vals);
      restored[s] = vals.length;
    });
    var skipped = [];
    (run.patches || []).forEach(function (p) {
      if (!p.afterAt) return;                         // never applied (a run cut short)
      var cur = getById_(p.sheet, p.id), copy = patchCopy[p.sheet + '|' + p.id];
      if (!cur || !copy || String(cur.updatedAt) !== String(p.afterAt)) { skipped.push({ sheet: p.sheet, id: p.id }); return; }
      var back; try { back = JSON.parse(copy.data); } catch (x) { skipped.push({ sheet: p.sheet, id: p.id }); return; }
      back.id = p.id; delete back.archiveRunId; writeRow(p.sheet, back);
    });
    // a bank line and its deposit always point at each other, or neither does: a side
    // whose partner is gone or matched elsewhere since is cleared, and listed
    var lines = readSheet(SHEETS.BANK_LINES), hs = readSheet(SHEETS.HANDOFFS);
    var lineById = Object.create(null), hById = Object.create(null);
    lines.forEach(function (l) { lineById[l.id] = l; }); hs.forEach(function (h) { hById[h.id] = h; });
    var back = Object.create(null); (bySheet[SHEETS.HANDOFFS] || []).concat(bySheet[SHEETS.BANK_LINES] || []).forEach(function (r) { back[r.rowId] = true; });
    hs.forEach(function (h) {
      if (!back[h.id] || !h.reconciledLineId) return;
      var l = lineById[h.reconciledLineId];
      if (!l || l.matchedHandoffId !== h.id) { h.reconciled = false; h.reconciledAt = null; h.reconciledLineId = null; writeRow(SHEETS.HANDOFFS, h); skipped.push({ sheet: SHEETS.HANDOFFS, id: h.id, unmatched: true }); }
    });
    lines.forEach(function (l) {
      if (!back[l.id] || !l.matchedHandoffId) return;
      var h = hById[l.matchedHandoffId];
      if (!h || h.reconciledLineId !== l.id) { l.status = 'unmatched'; l.matchedHandoffId = null; l.matchedAt = null; l.matchedBy = null; writeRow(SHEETS.BANK_LINES, l); skipped.push({ sheet: SHEETS.BANK_LINES, id: l.id, unmatched: true }); }
    });
    run.status = 'restored'; run.restoredBy = user.id; run.restoredAt = new Date().toISOString(); run.restoredCounts = restored; run.restoreSkipped = skipped.slice(0, 200);
    run = writeRow(SHEETS.ARCHIVE_RUNS, run);
    // the archived copies of a restored run are not needed twice
    archTakeRows_(SHEETS.ARCHIVED_ROWS, copies.map(function (r) { return r.id; }));
    logAudit_('archive_restore', user.id, run.id + ' ' + Object.keys(restored).map(function (s) { return s + ':' + restored[s]; }).join(', ') + (skipped.length ? ' (edge rows left as they are: ' + skipped.length + ')' : ''));
    return { ok: true, run: archRunView_(run), restored: restored, skipped: skipped };
  } finally { try { lock.releaseLock(); } catch (e) {} }
}
