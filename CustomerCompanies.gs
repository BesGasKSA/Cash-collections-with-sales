// ---------- Customer companies above their branches (2026-12-17, the owner) ----------
// "One company, different branches": many credit customers are one legal company with several sites,
// kept until now as one customer per site ("<company> - <branch>"). A company row (sheet
// customer_companies, number CG-) now sits above them. It holds what belongs to the legal entity:
// legal name, CR, unified number, VAT, national address, signatory, the credit limit, the
// quotation and the contract. Each branch stays the customer row it always was (same id, name and
// history: entries, payments, invoices and delivery fees all point at it) and gains companyId and
// branchName. A customer with no company works exactly as before.
// Grouping is done in the app by the admin: suggestCustomerCompanies proposes groups from the
// names, applyCustomerCompanies writes the confirmed ones. Nothing is merged or renamed.

var CC_LEGAL_FIELDS_ = ['entityType', 'legalName', 'crNumber', 'unifiedNo', 'vatNumber', 'creditLimit'];

function ccAll_() { return readSheet(SHEETS.CUSTOMER_COMPANIES); }
function ccGet_(id) { return id ? getById_(SHEETS.CUSTOMER_COMPANIES, String(id)) : null; }
function ccBranches_(coId, customers) { return (customers || readSheet(SHEETS.CUSTOMERS)).filter(function (c) { return c.companyId === coId; }); }

// the delivery fee per unit a company is quoted: per product, the fee most of its branches carry
function ccDeliveryFees_(co, customers) {
  var votes = Object.create(null);
  ccBranches_(co.id, customers).forEach(function (b) {
    var f = b.deliveryFees || {};
    safeOwnKeys_(f).forEach(function (pid) { var v = String(Number(f[pid] || 0)); (votes[pid] = votes[pid] || Object.create(null))[v] = (votes[pid][v] || 0) + 1; });
  });
  var out = {};
  safeOwnKeys_(votes).forEach(function (pid) { var best = null, n = -1; safeOwnKeys_(votes[pid]).forEach(function (v) { if (votes[pid][v] > n || (votes[pid][v] === n && Number(v) > Number(best))) { best = v; n = votes[pid][v]; } }); out[pid] = Number(best); });
  return out;
}
// the party of a quotation or contract: a company, or a customer that belongs to none
function qtPartyRow_(id) {
  id = String(id || '');
  var co = ccGet_(id);
  if (co) { co = JSON.parse(JSON.stringify(co)); co.isCompany = true; co.deliveryFees = co.deliveryFees || ccDeliveryFees_(co); return co; }
  return getById_(SHEETS.CUSTOMERS, id);
}
// every customer row a party stands for: a company's branches, or the customer itself
function qtPartyCustomerIds_(id, customers) {
  var co = ccGet_(id);
  return co ? ccBranches_(co.id, customers).map(function (b) { return b.id; }) : [String(id)];
}

// "<company> - <branch>", "<company>-<branch>": the company part and the branch part, or null
function ccSplitName_(name) {
  var s = String(name || '').replace(/\s+/g, ' ').trim();
  var i = s.indexOf(' - ');
  var a, b;
  if (i > 0) { a = s.slice(0, i); b = s.slice(i + 3); }
  else { var m = /^(.*?\S)\s*[-–]\s*(\S.*)$/.exec(s); if (!m) return null; a = m[1]; b = m[2]; }
  a = a.trim(); b = b.trim();
  return a && b ? { company: a, branch: b } : null;
}

function actionSuggestCustomerCompanies_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var customers = readSheet(SHEETS.CUSTOMERS).filter(function (c) { return !c.companyId; });
  var companies = ccAll_(), byCoName = Object.create(null);
  companies.forEach(function (co) { byCoName[normalizeName_(co.name)] = co; });
  var groups = Object.create(null), order = [];
  customers.forEach(function (c) {
    var sp = ccSplitName_(c.name);
    if (!sp) return;
    var k = normalizeName_(sp.company);
    if (!groups[k]) { groups[k] = { name: sp.company, branches: [] }; order.push(k); }
    groups[k].branches.push({ customerId: c.id, code: c.code || '', name: c.name, branchName: sp.branch });
  });
  // a customer named exactly as a group is that company's head office
  customers.forEach(function (c) {
    var k = normalizeName_(c.name);
    if (groups[k] && !groups[k].branches.some(function (b) { return b.customerId === c.id; })) groups[k].branches.unshift({ customerId: c.id, code: c.code || '', name: c.name, branchName: '' });
  });
  var out = order.map(function (k) { var g = groups[k]; g.existingCompanyId = byCoName[k] ? byCoName[k].id : null; return g; })
    .filter(function (g) { return g.branches.length >= 2 || g.existingCompanyId; })
    .sort(function (a, b) { return b.branches.length - a.branches.length || a.name.localeCompare(b.name); });
  return { ok: true, groups: out, ungrouped: customers.length - out.reduce(function (s, g) { return s + g.branches.length; }, 0) };
}

function ccNameClean_(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 200); }
// a branch keeps no contract of its own once it joins a company: the company's governs it
function ccOwnContract_(customerId) {
  var live = function (r) { return ['draft', 'pending', 'approved', 'accepted'].indexOf(r.status) >= 0; };
  return readSheet(SHEETS.QUOTATIONS).some(function (q) { return q.customerId === customerId && live(q); }) ||
    readSheet(SHEETS.CONTRACTS).some(function (c) { return c.customerId === customerId && live(c); });
}
// check one group of the admin's confirmation; nothing is written here
function ccCheckGroup_(g, custById, coByName, seen) {
  if (!g || typeof g !== 'object') return { error: 'invalid_input' };
  var name = ccNameClean_(g.name);
  if (!name) return { error: 'name_required' };
  var co = g.existingCompanyId ? ccGet_(g.existingCompanyId) : null;
  if (g.existingCompanyId && !co) return { error: 'not_found' };
  if (!co && coByName[normalizeName_(name)]) return { error: 'company_exists', companyId: coByName[normalizeName_(name)].id };
  var br = Array.isArray(g.branches) ? g.branches : [];
  if (!br.length || br.length > 200) return { error: 'branches_required' };
  for (var i = 0; i < br.length; i++) {
    var c = custById[String(br[i] && br[i].customerId || '')];
    if (!c) return { error: 'unknown_customer', index: i };
    if (seen[c.id]) return { error: 'duplicate_line', index: i };
    seen[c.id] = 1;
    if (c.companyId && (!co || c.companyId !== co.id)) return { error: 'customer_in_company', index: i, customerId: c.id };
    if (ccOwnContract_(c.id)) return { error: 'customer_has_contract', index: i, customerId: c.id };
  }
  return { name: name, company: co, branches: br.map(function (b) { return { customer: custById[String(b.customerId)], branchName: ccNameClean_(b.branchName) }; }) };
}
function ccWriteGroup_(chk, user, now) {
  var co = chk.company;
  if (!co) {
    co = writeRow(SHEETS.CUSTOMER_COMPANIES, { code: nextCode_('customer_company'), name: chk.name, active: true, createdAt: now, createdBy: user.id, updatedAt: now });
    logAudit_('customer_company_created', user.id, co.id + ' ' + (co.code || '') + ' ' + co.name);
  }
  chk.branches.forEach(function (b) {
    var c = b.customer, was = c.companyId || '';
    c.companyId = co.id; c.branchName = b.branchName; c.updatedAt = now;
    writeRow(SHEETS.CUSTOMERS, c);
    logAudit_('customer_branch_set', user.id, c.id + ' → ' + co.id + (was && was !== co.id ? ' (was ' + was + ')' : '') + (b.branchName ? ' · ' + b.branchName : ''));
  });
  return co;
}
// the admin's confirmed groups, all checked before anything is written
// company and branch names get their other languages like every name; a failure never fails the save
function ccTranslate_(names) {
  var list = [];
  names.forEach(function (n) { if (n) list = list.concat(translatableOf_({ name: n })); });
  try { if (list.length) fillTranslations_(list); } catch (eTr) { console.error('company names: ' + eTr); }
}
function actionApplyCustomerCompanies_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var groups = Array.isArray(req.groups) ? req.groups : [];
  if (!groups.length || groups.length > 60) return { ok: false, error: 'invalid_input' };
  return withCashLock_(function () {
    var custById = Object.create(null); readSheet(SHEETS.CUSTOMERS).forEach(function (c) { custById[c.id] = c; });
    var coByName = Object.create(null); ccAll_().forEach(function (co) { coByName[normalizeName_(co.name)] = co; });
    var seen = Object.create(null), names = Object.create(null), checked = [];
    for (var i = 0; i < groups.length; i++) {
      var chk = ccCheckGroup_(groups[i], custById, coByName, seen);
      if (chk.error) { chk.group = i; chk.ok = false; return chk; }
      var nk = chk.company ? 'id:' + chk.company.id : normalizeName_(chk.name);
      if (names[nk]) return { ok: false, error: 'company_exists', group: i };
      names[nk] = 1; checked.push(chk);
    }
    var now = new Date().toISOString(), made = [];
    checked.forEach(function (chk) { var co = ccWriteGroup_(chk, user, now); made.push({ id: co.id, code: co.code || '', name: co.name, branches: chk.branches.length }); });
    var names = []; checked.forEach(function (chk) { names.push(chk.company ? '' : chk.name); chk.branches.forEach(function (b) { names.push(b.branchName); }); });
    ccTranslate_(names);
    return { ok: true, companies: made };
  });
}

// create or rename a company, and set its legal identity (admin: master data)
function actionSaveCustomerCompany_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var d = req.company || {};
  var c = cuProfileClean_(req.profile || {});
  if (c.error) return { ok: false, error: c.error, field: c.field };
  return withCashLock_(function () {
    var co = d.id ? ccGet_(d.id) : null;
    if (d.id && !co) return { ok: false, error: 'not_found' };
    var name = d.name != null ? ccNameClean_(d.name) : (co ? co.name : '');
    if (!name) return { ok: false, error: 'name_required', field: 'name' };
    var clash = ccAll_().filter(function (x) { return (!co || x.id !== co.id) && normalizeName_(x.name) === normalizeName_(name); })[0];
    if (clash) return { ok: false, error: 'company_exists', companyId: clash.id };
    var now = new Date().toISOString(), diff = [];
    if (!co) co = { code: nextCode_('customer_company'), active: true, createdAt: now, createdBy: user.id };
    if (co.name !== name) { diff.push('name: ' + (co.name || '') + ' → ' + name); co.name = name; }
    if (d.nameEn != null) { var en = ccNameClean_(d.nameEn); if ((co.nameEn || '') !== en) { diff.push('nameEn: ' + (co.nameEn || '') + ' → ' + en); co.nameEn = en; } }
    if (d.active != null) { var act = d.active !== false; if ((co.active !== false) !== act) { diff.push('active: ' + (co.active !== false) + ' → ' + act); co.active = act; } }
    safeOwnKeys_(c.profile).forEach(function (k) {
      var was = co[k] == null ? '' : String(co[k]), now2 = c.profile[k] == null ? '' : String(c.profile[k]);
      if (was !== now2) { diff.push(k + ': ' + was + ' → ' + now2); co[k] = c.profile[k]; }
    });
    if (!diff.length && co.id) return { ok: true, company: co, unchanged: true };
    co.updatedAt = now;
    co = writeRow(SHEETS.CUSTOMER_COMPANIES, co);
    logAudit_('customer_company', user.id, co.id + ' ' + diff.join('; '));
    try { fillTranslations_(translatableOf_({ name: co.name })); } catch (eTr) {}
    return { ok: true, company: co };
  });
}

// put customers under a company, rename a branch, or take one out (companyId null)
function actionSetCustomerBranches_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var list = Array.isArray(req.branches) ? req.branches : [];
  if (!list.length || list.length > 200) return { ok: false, error: 'invalid_input' };
  return withCashLock_(function () {
    var co = req.companyId ? ccGet_(req.companyId) : null;
    if (req.companyId && !co) return { ok: false, error: 'not_found' };
    var now = new Date().toISOString(), rows = [], seen = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var c = getById_(SHEETS.CUSTOMERS, String(list[i] && list[i].customerId || ''));
      if (!c) return { ok: false, error: 'unknown_customer', index: i };
      if (seen[c.id]) return { ok: false, error: 'duplicate_line', index: i };
      seen[c.id] = 1;
      if (co && c.companyId && c.companyId !== co.id) return { ok: false, error: 'customer_in_company', index: i, customerId: c.id };
      if (co && c.companyId !== co.id && ccOwnContract_(c.id)) return { ok: false, error: 'customer_has_contract', index: i, customerId: c.id };
      rows.push({ c: c, branchName: ccNameClean_(list[i].branchName) });
    }
    rows.forEach(function (r) {
      var c = r.c, was = c.companyId || '';
      if (co) { c.companyId = co.id; c.branchName = r.branchName; }
      else { delete c.companyId; delete c.branchName; }
      c.updatedAt = now;
      writeRow(SHEETS.CUSTOMERS, c);
      logAudit_(co ? 'customer_branch_set' : 'customer_branch_removed', user.id, c.id + (co ? ' → ' + co.id + (r.branchName ? ' · ' + r.branchName : '') : ' (was ' + was + ')'));
    });
    if (co) ccTranslate_(rows.map(function (r) { return r.branchName; }));
    return { ok: true, count: rows.length };
  });
}

// a company with no branches, quotations or contracts may be removed
function actionDeleteCustomerCompany_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  return withCashLock_(function () {
    var co = ccGet_(req.id);
    if (!co) return { ok: false, error: 'not_found' };
    if (ccBranches_(co.id).length) return { ok: false, error: 'has_children' };
    if (readSheet(SHEETS.QUOTATIONS).some(function (q) { return q.customerId === co.id; }) || readSheet(SHEETS.CONTRACTS).some(function (c) { return c.customerId === co.id; })) return { ok: false, error: 'has_children' };
    deleteRow_(SHEETS.CUSTOMER_COMPANIES, co.id);
    logAudit_('customer_company_deleted', user.id, co.id + ' ' + co.name);
    return { ok: true };
  });
}

// the company's consolidated statement: every branch's sales and payments, each line naming its branch,
// plus each branch's own totals, which add up to the company's to the halala
function actionCompanyStatement_(req, user) {
  if (!custCanRead_(user)) return { ok: false, error: 'forbidden' };
  var co = ccGet_(req.companyId);
  if (!co) return { ok: false, error: 'not_found' };
  var from = req.dateFrom ? String(req.dateFrom) : '2000-01-01', to = req.dateTo ? String(req.dateTo) : todayRiyadh_();
  if (!invDateOk_(from) && from !== '2000-01-01' || !invDateOk_(to) || from > to) return { ok: false, error: 'invalid_period' };
  var branches = ccBranches_(co.id), ev = [], per = Object.create(null);
  branches.forEach(function (b) {
    per[b.id] = { customerId: b.id, code: b.code || '', name: b.name, branchName: b.branchName || '', opening: 0, debit: 0, credit: 0, closing: 0 };
    custEvents_(b.id).forEach(function (x) { x.customerId = b.id; x.siteName = b.branchName || b.name; ev.push(x); });
  });
  ev.sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || String(a.at).localeCompare(String(b.at)); });
  var bal = 0, opening = 0, lines = [], tD = 0, tC = 0, started = false;
  ev.forEach(function (x) {
    if (x.date > to) return;
    var p = per[x.customerId];
    if (x.date < from) { bal += x.debit - x.credit; p.opening += x.debit - x.credit; return; }
    if (!started) { opening = r2_(bal); started = true; }
    bal += x.debit - x.credit; tD += x.debit; tC += x.credit; p.debit += x.debit; p.credit += x.credit;
    x.balance = r2_(bal); lines.push(x);
  });
  if (!started) opening = r2_(bal);
  var debts = [], paid = 0, today = Date.parse(to + 'T00:00:00Z');
  ev.forEach(function (x) { if (x.date > to) return; if (x.debit) debts.push({ date: x.date, left: x.debit }); paid += x.credit; });
  debts.forEach(function (d) { var take = Math.min(d.left, paid); d.left -= take; paid -= take; });
  var aging = { d0_30: 0, d31_60: 0, d61_90: 0, d90: 0 };
  debts.forEach(function (d) { if (d.left <= 0.004) return; var age = (today - Date.parse(d.date + 'T00:00:00Z')) / 864e5;
    aging[age <= 30 ? 'd0_30' : age <= 60 ? 'd31_60' : age <= 90 ? 'd61_90' : 'd90'] += d.left; });
  safeOwnKeys_(aging).forEach(function (k) { aging[k] = r2_(aging[k]); });
  var byBranch = branches.map(function (b) { var p = per[b.id]; p.opening = r2_(p.opening); p.debit = r2_(p.debit); p.credit = r2_(p.credit); p.closing = r2_(p.opening + p.debit - p.credit); return p; });
  return { ok: true, company: co, customer: { id: co.id, code: co.code, name: co.legalName || co.name }, dateFrom: from, dateTo: to, opening: opening, lines: lines,
    debit: r2_(tD), credit: r2_(tC), closing: r2_(bal), advance: r2_(paid), aging: aging, branches: byBranch, seller: companyProfile_() };
}

// one bank transfer from head office, shared over the branches it pays for: one payment row per
// branch, all carrying the same reference and groupRef, written together or not at all
function actionRecordCompanyPayment_(req, user) {
  if (!custCanWrite_(user)) return { ok: false, error: 'forbidden' };
  var co = ccGet_(req.companyId);
  if (!co) return { ok: false, error: 'not_found' };
  var date = String(req.date || '');
  if (!invDateOk_(date)) return { ok: false, error: 'invalid_date' };
  if (date > todayRiyadh_()) return { ok: false, error: 'future_date' };
  var ref = String(req.ref || '').trim().slice(0, 120);
  if (!ref) return { ok: false, error: 'deposit_needs_reference' };
  var al = Array.isArray(req.allocations) ? req.allocations : [];
  if (!al.length || al.length > 200) return { ok: false, error: 'invalid_input' };
  var lock = scriptLock_();
  lock.waitLock(30000);
  try {
    freshenExec_();
    var mine = Object.create(null); ccBranches_(co.id).forEach(function (b) { mine[b.id] = b; });
    var refKey = ref.replace(/\s+/g, '').toUpperCase(), seen = Object.create(null), rows = [], total = 0;
    var pays = readSheet(SHEETS.CUSTOMER_PAYMENTS).filter(function (p) { return !p.voided && String(p.ref || '').replace(/\s+/g, '').toUpperCase() === refKey; });
    for (var i = 0; i < al.length; i++) {
      var cid = String(al[i] && al[i].customerId || ''), amt = Number(al[i] && al[i].amount);
      if (!mine[cid]) return { ok: false, error: 'not_a_branch', index: i };
      if (seen[cid]) return { ok: false, error: 'duplicate_line', index: i };
      seen[cid] = 1;
      if (!isFinite(amt) || amt < 0 || amt > 100000000) return { ok: false, error: 'invalid_amount', index: i };
      if (amt === 0) continue;
      if (pays.some(function (p) { return p.customerId === cid; })) return { ok: false, error: 'payment_exists', index: i };
      rows.push({ customerId: cid, amount: r2_(amt) }); total += amt;
    }
    if (!rows.length) return { ok: false, error: 'invalid_amount' };
    var now = new Date().toISOString(), note = String(req.note || '').trim().slice(0, 500), out = [];
    rows.forEach(function (r) {
      out.push(writeRow(SHEETS.CUSTOMER_PAYMENTS, { customerId: r.customerId, companyId: co.id, groupRef: ref, date: date, amount: r.amount, method: 'bank', ref: ref,
        note: note, enteredBy: user.id, createdAt: now, voided: false }));
    });
    logAudit_('company_payment', user.id, co.id + ' ' + r2_(total) + ' ' + ref + ' (' + out.length + ' branches)');
    return { ok: true, payments: out, total: r2_(total) };
  } finally { try { lock.releaseLock(); } catch (e2) {} }
}

// a wrong head-office transfer is voided whole: every branch's share of that reference, never one of them
function actionVoidCompanyPayment_(req, user) {
  if (!custCanWrite_(user)) return { ok: false, error: 'forbidden' };
  var reason = String(req.reason || '').trim(), ref = String(req.ref || '').trim();
  if (!reason) return { ok: false, error: 'reason_required' };
  var co = ccGet_(req.companyId);
  if (!co || !ref) return { ok: false, error: 'not_found' };
  return withCashLock_(function () {
    var rows = readSheet(SHEETS.CUSTOMER_PAYMENTS).filter(function (p) { return p.companyId === co.id && p.groupRef === ref; });
    if (!rows.length) return { ok: false, error: 'not_found' };
    rows = rows.filter(function (p) { return !p.voided; });
    if (!rows.length) return { ok: false, error: 'already_voided' };
    var now = new Date().toISOString();
    rows.forEach(function (p) { p.voided = true; p.voidReason = reason.slice(0, 300); p.voidedBy = user.id; p.voidedAt = now; writeRow(SHEETS.CUSTOMER_PAYMENTS, p); });
    logAudit_('company_payment_void', user.id, co.id + ' ' + ref + ' (' + rows.length + ' branches) ' + reason.slice(0, 200));
    return { ok: true, count: rows.length };
  });
}

// meta: every company with its contract in force; legal data and the limit only for company-wide roles
function ccMeta_(user, conBy) {
  var wide = isCompanyWide_(user.role), customers = readSheetRO_(SHEETS.CUSTOMERS);
  return ccAll_().map(function (co) {
    var o = wide ? JSON.parse(JSON.stringify(co)) : { id: co.id, code: co.code || '', name: co.name, nameEn: co.nameEn || '', active: co.active !== false, creditLimit: co.creditLimit == null ? null : co.creditLimit };
    if (wide) o.deliveryFees = co.deliveryFees || ccDeliveryFees_(co, customers);
    if (conBy && conBy[co.id]) o.contract = conBy[co.id];
    return o;
  });
}

// a contract made with a company names its branches as the delivery points, unless the quotation named them
function ccDefaultPoints_(party, terms) {
  if (party && party.isCompany && !String(terms.deliveryPoints || '').trim()) {
    terms.deliveryPoints = ccBranches_(party.id).filter(function (b) { return b.active !== false; })
      .map(function (b) { return b.branchName || b.name; }).join('، ').slice(0, 1000);
  }
  return terms;
}
function ccMetaSafe_(user) { try { return ccMeta_(user, qtActiveContracts_()); } catch (e) { console.error('companies meta: ' + e); return []; } }
