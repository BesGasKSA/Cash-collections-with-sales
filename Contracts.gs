// ---------- Quotations and supply contracts (2026-12-16, the owner) ----------
// A credit customer's commercial file, from the first offer to the signed contract:
//   customer profile (legal identity, national address, signatory, credit limit)
//   -> quotation QT-YYYY-NNNNNN: lines priced from the product's price plus the customer's
//      delivery fee per unit, VAT, a validity date and the commercial terms; revisions keep the
//      number (rev 2, 3...) and leave the earlier one on file, superseded
//   -> approval by someone other than its author (four eyes) -> accepted by the customer
//   -> contract CON-YYYY-NNNNNN: the owner's Word template (ContractTemplate.gs) filled from the
//      customer, the company profile and the quotation, plus the contract's own terms
//   -> approval by admin or finance, never its author or editor: the contract is frozen as a
//      snapshot (the rendered text, the price table and every value) and stamped with an
//      HMAC-SHA256 over it, a QR to the public verifyContract action and the company seal image.
// An approved contract is never edited: a change is an amendment (version 2...) that supersedes
// it once approved; termination needs a reason. Every step is kept in the row's history and in
// the audit trail. Nothing here touches the cash chain: credit sales still follow settleCredit_.

var QT_DRAFT_ROLES_ = ['admin', 'finance', 'operations_manager', 'deputy_operations_manager'];
var QT_APPROVE_ROLES_ = ['admin', 'finance', 'operations_manager'];
var CON_APPROVE_ROLES_ = ['admin', 'finance'];
function qtCanRead_(user) { return isCompanyWide_(user.role); }
function qtCanDraft_(user) { return QT_DRAFT_ROLES_.indexOf(user.role) >= 0; }

// the template a new draft uses; an existing contract keeps its own version
function conTemplate_(v) { return CON_TEMPLATE_V1_; }

// ---- the customer's contract profile ----
var CU_PROFILE_FIELDS_ = ['entityType', 'legalName', 'crNumber', 'unifiedNo', 'vatNumber', 'buildingNo', 'street', 'district', 'city',
  'postalCode', 'additionalNo', 'shortAddress', 'phone', 'email', 'contactName', 'contactTitle', 'contactPhone', 'contactEmail', 'creditLimit'];
function saUnifiedOk_(v) { return /^7\d{9}$/.test(String(v || '')); }
function cuProfileClean_(d) {
  if (!d || typeof d !== 'object') return { error: 'invalid_input' };
  var o = {};
  CU_PROFILE_FIELDS_.forEach(function (k) { if (hasOwn_(d, k) && d[k] != null) o[k] = String(d[k]).trim().slice(0, 200); });
  ['crNumber', 'unifiedNo', 'vatNumber', 'postalCode', 'buildingNo', 'additionalNo'].forEach(function (k) { if (o[k] != null) o[k] = toAsciiDigits_(o[k]).replace(/\s+/g, ''); });
  if (o.entityType != null && o.entityType !== '' && ['company', 'establishment'].indexOf(o.entityType) < 0) return { error: 'invalid_input', field: 'entityType' };
  if (o.crNumber && !saCrOk_(o.crNumber)) return { error: 'invalid_cr_number', field: 'crNumber' };
  if (o.unifiedNo && !saUnifiedOk_(o.unifiedNo)) return { error: 'invalid_unified_number', field: 'unifiedNo' };
  if (o.vatNumber && !saVatOk_(o.vatNumber)) return { error: 'invalid_vat_number', field: 'vatNumber' };
  if (o.postalCode && !/^\d{5}$/.test(o.postalCode)) return { error: 'invalid_postal_code', field: 'postalCode' };
  if (o.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.email)) return { error: 'invalid_email', field: 'email' };
  if (o.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.contactEmail)) return { error: 'invalid_email', field: 'contactEmail' };
  if (o.creditLimit != null) {
    if (o.creditLimit === '') o.creditLimit = null;
    else { var cl = Number(toAsciiDigits_(o.creditLimit)); if (!isFinite(cl) || cl < 0 || cl > 1e9) return { error: 'invalid_amount', field: 'creditLimit' }; o.creditLimit = r2_(cl); }
  }
  return { profile: o };
}
function toAsciiDigits_(s) {
  return String(s == null ? '' : s).replace(/[٠-٩]/g, function (c) { return String(c.charCodeAt(0) - 0x660); })
    .replace(/[۰-۹]/g, function (c) { return String(c.charCodeAt(0) - 0x6F0); });
}
// the profile is master data (VAT, CR and address print on tax invoices, the credit limit flags sales): admin only
function actionSaveCustomerProfile_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var c = cuProfileClean_(req.profile);
  if (c.error) return { ok: false, error: c.error, field: c.field };
  return withCashLock_(function () {
    // a company's legal identity is saved on the company; a branch of a company keeps only its site details
    var isCo = !!req.companyId;
    var cu = isCo ? ccGet_(req.companyId) : getById_(SHEETS.CUSTOMERS, req.customerId);
    if (!cu) return { ok: false, error: isCo ? 'not_found' : 'unknown_customer' };
    if (!isCo && cu.companyId) {
      var legal = CC_LEGAL_FIELDS_.filter(function (k) { return hasOwn_(c.profile, k) && String(c.profile[k] == null ? '' : c.profile[k]) !== String(cu[k] == null ? '' : cu[k]); });
      if (legal.length) return { ok: false, error: 'legal_on_company', field: legal[0], companyId: cu.companyId };
      CC_LEGAL_FIELDS_.forEach(function (k) { delete c.profile[k]; });
    }
    var diff = [];
    safeOwnKeys_(c.profile).forEach(function (k) {
      var was = cu[k] == null ? '' : String(cu[k]), now = c.profile[k] == null ? '' : String(c.profile[k]);
      if (was !== now) { diff.push(k + ': ' + was + ' → ' + now); cu[k] = c.profile[k]; }
    });
    if (!diff.length) return isCo ? { ok: true, company: cu, unchanged: true } : { ok: true, customer: cu, unchanged: true };
    cu.updatedAt = new Date().toISOString();
    writeRow(isCo ? SHEETS.CUSTOMER_COMPANIES : SHEETS.CUSTOMERS, cu);
    logAudit_(isCo ? 'customer_company' : 'customer_profile', user.id, cu.id + ' ' + diff.join('; '));
    return isCo ? { ok: true, company: cu } : { ok: true, customer: cu };
  });
}

// ---- shared terms (quotation and contract) ----
var CON_TERM_DEFAULTS_ = {
  deliveryDays: 1, custodyCount: 0, depositPerCylinder: 0, returnDays: 15, priceRejectDays: 15,
  paymentMode: 'monthly', paymentDays: 30, suspendAfterDays: 30, termMonths: 12, renewNoticeDays: 30,
  cureDays: 15, convenienceDays: 60, forceNoticeDays: 7, forceMaxDays: 60, disputeDays: 30,
  ownership: 'first', orderMode: 'delegate', orderDetails: '', deliveryPoints: '', minQty: ''
};
var CON_TERM_INTS_ = { deliveryDays: [0, 90], custodyCount: [0, 100000], returnDays: [0, 365], priceRejectDays: [0, 365], paymentDays: [0, 365],
  suspendAfterDays: [0, 365], termMonths: [1, 120], renewNoticeDays: [0, 365], cureDays: [0, 365], convenienceDays: [0, 365],
  forceNoticeDays: [0, 365], forceMaxDays: [0, 3650], disputeDays: [0, 365] };
var CON_TERM_ENUMS_ = { paymentMode: ['monthly', 'advance', 'on_delivery'], ownership: ['first', 'second'], orderMode: ['delegate', 'periodic'] };
function conTermsClean_(t, base) {
  var o = {}, src = t && typeof t === 'object' ? t : {};
  safeOwnKeys_(CON_TERM_DEFAULTS_).forEach(function (k) { o[k] = base && hasOwn_(base, k) ? base[k] : CON_TERM_DEFAULTS_[k]; });
  for (var k in CON_TERM_INTS_) {
    if (!hasOwn_(CON_TERM_INTS_, k) || !hasOwn_(src, k) || src[k] === '' || src[k] == null) continue;
    var n = Number(toAsciiDigits_(src[k])), lim = CON_TERM_INTS_[k];
    if (!isFinite(n) || Math.floor(n) !== n || n < lim[0] || n > lim[1]) return { error: 'invalid_term', field: k };
    o[k] = n;
  }
  if (hasOwn_(src, 'depositPerCylinder') && src.depositPerCylinder !== '' && src.depositPerCylinder != null) {
    var dp = Number(toAsciiDigits_(src.depositPerCylinder));
    if (!isFinite(dp) || dp < 0 || dp > 100000) return { error: 'invalid_term', field: 'depositPerCylinder' };
    o.depositPerCylinder = r2_(dp);
  }
  for (var e in CON_TERM_ENUMS_) {
    if (!hasOwn_(CON_TERM_ENUMS_, e) || !hasOwn_(src, e) || src[e] == null || src[e] === '') continue;
    if (CON_TERM_ENUMS_[e].indexOf(String(src[e])) < 0) return { error: 'invalid_term', field: e };
    o[e] = String(src[e]);
  }
  ['orderDetails', 'deliveryPoints', 'minQty'].forEach(function (k) { if (hasOwn_(src, k) && src[k] != null) o[k] = String(src[k]).trim().slice(0, 1000); });
  return { terms: o };
}

// ---- lines ----
// The default price of a line: the product's price plus the customer's delivery fee per unit,
// because the contract's prices include delivery (clauses 4.4 and 7.1). A different price is
// kept and marked manual; a price below that list figure is flagged for the approver.
function qtListPrice_(p, cu) {
  var base = Number(p.unitPrice || 0), fee = Number(((cu && cu.deliveryFees) || {})[p.id] || 0);
  return { list: r2_(base + fee), base: r2_(base), fee: r2_(fee) };
}
function qtLinesClean_(lines, cu, vatRate) {
  if (!Array.isArray(lines) || !lines.length) return { error: 'lines_required' };
  if (lines.length > 40) return { error: 'invalid_input' };
  var out = [], seen = {};
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i] || {};
    var p = l.productId ? getById_(SHEETS.PRODUCTS, String(l.productId)) : null;
    if (!p || p.active === false) return { error: 'invalid_product', index: i };
    if (seen[p.id]) return { error: 'duplicate_line', index: i };
    seen[p.id] = 1;
    var lp = qtListPrice_(p, cu);
    var price = l.unitPrice === '' || l.unitPrice == null ? lp.list : Number(toAsciiDigits_(l.unitPrice));
    if (!isFinite(price) || price < 0 || price > 1e7) return { error: 'invalid_price', index: i };
    var qty = l.qty === '' || l.qty == null ? 0 : Number(toAsciiDigits_(l.qty));
    if (!isFinite(qty) || qty < 0 || qty > 1e7) return { error: 'invalid_qty', index: i };
    price = r2_(price);
    var amount = r2_(qty * price), ex = r2_(amount / (1 + vatRate));
    out.push({ productId: p.id, code: p.code || '', name: p.name || '', nameEn: p.nameEn || '', qty: qty, unitPrice: price,
      listPrice: lp.list, basePrice: lp.base, deliveryFee: lp.fee, manual: Math.abs(price - lp.list) > 0.004, belowList: price < lp.list - 0.004,
      unitEx: Math.round(price / (1 + vatRate) * 10000) / 10000, amount: amount, ex: ex, vat: r2_(amount - ex) });
  }
  return { lines: out };
}
function qtTotals_(lines) {
  var t = { ex: 0, vat: 0, total: 0 };
  lines.forEach(function (l) { t.ex += l.ex; t.vat += l.vat; t.total += l.amount; });
  return { ex: r2_(t.ex), vat: r2_(t.vat), total: r2_(t.total) };
}
function qtHistory_(row, user, a, note) {
  (row.history = row.history || []).push({ at: new Date().toISOString(), by: user ? user.id : 'system', byName: user ? (user.name || '') : '', a: a, note: note ? String(note).slice(0, 1000) : '' });
}
function qtNoteOf_(req) { return String(req.note || req.reason || '').trim().slice(0, 1000); }
function addDays_(ymd, n) { var d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function addMonths_(ymd, n) {
  var y = Number(ymd.slice(0, 4)), m = Number(ymd.slice(5, 7)) - 1 + n, d = Number(ymd.slice(8, 10));
  var ny = y + Math.floor(m / 12), nm = ((m % 12) + 12) % 12;
  var last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ny, nm, Math.min(d, last))).toISOString().slice(0, 10);
}
function ymdOk_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s + 'T00:00:00Z').getTime()); }

// what a quotation is now: an approved or pending offer past its date has expired
function qtState_(q) {
  if ((q.status === 'approved' || q.status === 'pending' || q.status === 'draft') && q.validUntil && q.validUntil < todayRiyadh_()) return 'expired';
  return q.status;
}
function qtOut_(q) { var o = JSON.parse(JSON.stringify(q)); o.state = qtState_(q); return o; }
// the one person who may not approve: whoever wrote, edited or submitted this revision
function qtParties_(row) {
  var p = {}; if (row.createdBy) p[row.createdBy] = 1; if (row.submittedBy) p[row.submittedBy] = 1;
  (row.editors || []).forEach(function (id) { p[id] = 1; });
  return p;
}
// the number is given here when the row is first written (txStamp_ only numbers once TX_NUMBERED_V1 is set)
function qtNumber_(sheet, row) { if (!row.txNo) row.txNo = txNext_(TX_PREFIX_[sheet], todayRiyadh_().slice(0, 4)); return row; }
function qtFind_(clientRef, userId, sheet) {
  if (!clientRef) return null;
  return readSheet(sheet).filter(function (r) { return r.clientRef === clientRef && r.createdBy === userId; })[0] || null;
}

// ---- quotations ----
function actionListQuotations_(req, user) {
  if (!qtCanRead_(user)) return { ok: false, error: 'forbidden' };
  var rows = readSheet(SHEETS.QUOTATIONS).filter(function (q) { return !req.customerId || q.customerId === req.customerId; });
  return { ok: true, quotations: rows.map(function (q) { var o = qtOut_(q); delete o.history; return o; }) };
}
function actionGetQuotation_(req, user) {
  if (!qtCanRead_(user)) return { ok: false, error: 'forbidden' };
  var q = getById_(SHEETS.QUOTATIONS, req.id);
  if (!q) return { ok: false, error: 'not_found' };
  var revs = readSheet(SHEETS.QUOTATIONS).filter(function (r) { return (r.rootId || r.id) === (q.rootId || q.id); })
    .sort(function (a, b) { return Number(a.rev || 1) - Number(b.rev || 1); }).map(function (r) { return { id: r.id, rev: r.rev || 1, state: qtState_(r), createdAt: r.createdAt, total: r.totals && r.totals.total }; });
  var out = qtOut_(q); out.revisions = revs;
  out.canApprove = QT_APPROVE_ROLES_.indexOf(user.role) >= 0 && !qtParties_(q)[user.id];
  return { ok: true, quotation: out };
}
function actionSaveQuotation_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  var d = req.quotation || {};
  return withCashLock_(function () {
    var q = d.id ? getById_(SHEETS.QUOTATIONS, String(d.id)) : null;
    if (d.id && !q) return { ok: false, error: 'not_found' };
    if (q && q.status !== 'draft') return { ok: false, error: 'quote_locked' };
    if (!q) { var again = qtFind_(req.clientRef, user.id, SHEETS.QUOTATIONS); if (again) return { ok: true, quotation: qtOut_(again), already: true }; }
    var cu = qtPartyRow_(q ? q.customerId : d.customerId);
    if (!cu) return { ok: false, error: 'unknown_customer' };
    // a branch of a company is quoted through its company: one offer and one contract for all its sites
    if (cu.companyId) return { ok: false, error: 'use_company', companyId: cu.companyId };
    if (cu.active === false) return { ok: false, error: 'invalid_customer' };
    var vat = vatRate_();
    var lc = qtLinesClean_(d.lines, cu, vat);
    if (lc.error) return { ok: false, error: lc.error, index: lc.index };
    var tc = conTermsClean_(d.terms, q && q.terms);
    if (tc.error) return { ok: false, error: tc.error, field: tc.field };
    var valid = String(d.validUntil || (q && q.validUntil) || addDays_(todayRiyadh_(), 30));
    if (!ymdOk_(valid)) return { ok: false, error: 'invalid_date', field: 'validUntil' };
    if (valid < todayRiyadh_()) return { ok: false, error: 'valid_until_past', field: 'validUntil' };
    var now = new Date().toISOString();
    var row = q || { customerId: cu.id, status: 'draft', rev: 1, createdBy: user.id, createdAt: now, clientRef: req.clientRef ? String(req.clientRef).slice(0, 80) : null };
    row.lines = lc.lines; row.totals = qtTotals_(lc.lines); row.vatRate = vat; row.terms = tc.terms; row.validUntil = valid;
    row.note = String(d.note || '').trim().slice(0, 2000);
    row.belowList = lc.lines.some(function (l) { return l.belowList; });
    row.updatedAt = now; row.updatedBy = user.id;
    row.editors = (row.editors || []).concat(row.editors && row.editors.indexOf(user.id) >= 0 ? [] : [user.id]);
    qtHistory_(row, user, q ? 'edited' : 'created');
    row = writeRow(SHEETS.QUOTATIONS, qtNumber_(SHEETS.QUOTATIONS, row));
    if (!row.rootId) { row.rootId = row.id; row = writeRow(SHEETS.QUOTATIONS, row); }
    logAudit_(q ? 'quote_edited' : 'quote_created', user.id, (row.txNo || row.id) + ' rev ' + row.rev + ' ' + row.totals.total);
    return { ok: true, quotation: qtOut_(row) };
  });
}
function qtTransition_(req, user, fn) {
  return withCashLock_(function () {
    var q = getById_(SHEETS.QUOTATIONS, String(req.id || ''));
    if (!q) return { ok: false, error: 'not_found' };
    var res = fn(q);
    if (res) return res;
    q.updatedAt = new Date().toISOString();
    q = writeRow(SHEETS.QUOTATIONS, q);
    return { ok: true, quotation: qtOut_(q) };
  });
}
function actionSubmitQuotation_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  return qtTransition_(req, user, function (q) {
    if (q.status !== 'draft') return { ok: false, error: 'quote_locked' };
    if (qtState_(q) === 'expired') return { ok: false, error: 'quote_expired' };
    if (!q.lines || !q.lines.length) return { ok: false, error: 'lines_required' };
    var cu = qtPartyRow_(q.customerId);
    if (!cu) return { ok: false, error: 'unknown_customer' };
    q.status = 'pending'; q.submittedBy = user.id; q.submittedAt = new Date().toISOString();
    q.buyer = buyerOf_(cu); q.buyer.legalName = cu.legalName || cu.name || ''; q.buyer.entityType = cu.entityType || '';
    qtHistory_(q, user, 'submitted', qtNoteOf_(req));
    logAudit_('quote_submitted', user.id, (q.txNo || q.id) + ' rev ' + q.rev);
    qtNotify_('quote_approve', q);
  });
}
function actionDecideQuotation_(req, user) {
  if (QT_APPROVE_ROLES_.indexOf(user.role) < 0) return { ok: false, error: 'forbidden' };
  var decision = String(req.decision || ''), note = qtNoteOf_(req);
  if (['approve', 'reject'].indexOf(decision) < 0) return { ok: false, error: 'invalid_input' };
  if (decision === 'reject' && !note) return { ok: false, error: 'reason_required' };
  return qtTransition_(req, user, function (q) {
    if (q.status !== 'pending') return { ok: false, error: 'quote_not_pending' };
    if (qtParties_(q)[user.id]) return { ok: false, error: 'conflict_of_interest' };
    if (decision === 'approve' && qtState_(q) === 'expired') return { ok: false, error: 'quote_expired' };
    var now = new Date().toISOString();
    if (decision === 'approve') { q.status = 'approved'; q.approvedBy = user.id; q.approvedAt = now; q.approvalNote = note; }
    else { q.status = 'rejected'; q.rejectedBy = user.id; q.rejectedAt = now; q.rejectReason = note; }
    qtHistory_(q, user, decision === 'approve' ? 'approved' : 'rejected', note);
    logAudit_(decision === 'approve' ? 'quote_approved' : 'quote_rejected', user.id, (q.txNo || q.id) + ' rev ' + q.rev + (note ? ' ' + note : ''));
    qtNotify_(decision === 'approve' ? 'quote_approved' : 'quote_rejected', q);
  });
}
function actionAcceptQuotation_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  return qtTransition_(req, user, function (q) {
    if (q.status !== 'approved') return { ok: false, error: 'quote_not_approved' };
    if (qtState_(q) === 'expired') return { ok: false, error: 'quote_expired' };
    var on = String(req.acceptedOn || todayRiyadh_());
    if (!ymdOk_(on) || on > todayRiyadh_()) return { ok: false, error: 'invalid_date' };
    q.status = 'accepted'; q.acceptedBy = user.id; q.acceptedAt = new Date().toISOString(); q.acceptedOn = on; q.acceptNote = qtNoteOf_(req);
    qtHistory_(q, user, 'accepted', q.acceptNote);
    logAudit_('quote_accepted', user.id, (q.txNo || q.id) + ' rev ' + q.rev);
  });
}
function actionCancelQuotation_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  var note = qtNoteOf_(req);
  if (!note) return { ok: false, error: 'reason_required' };
  return qtTransition_(req, user, function (q) {
    if (['converted', 'cancelled', 'superseded'].indexOf(q.status) >= 0) return { ok: false, error: 'quote_locked' };
    q.status = 'cancelled'; q.cancelledBy = user.id; q.cancelledAt = new Date().toISOString(); q.cancelReason = note;
    qtHistory_(q, user, 'cancelled', note);
    logAudit_('quote_cancelled', user.id, (q.txNo || q.id) + ' ' + note);
  });
}
// a new revision of an offer that is no longer a draft: the same number, rev + 1, the earlier one superseded
function actionReviseQuotation_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  return withCashLock_(function () {
    var q = getById_(SHEETS.QUOTATIONS, String(req.id || ''));
    if (!q) return { ok: false, error: 'not_found' };
    var again = qtFind_(req.clientRef, user.id, SHEETS.QUOTATIONS);
    if (again && again.revisionOf === q.id) return { ok: true, quotation: qtOut_(again), already: true };
    if (['converted', 'cancelled', 'superseded', 'draft'].indexOf(q.status) >= 0) return { ok: false, error: 'quote_locked' };
    var now = new Date().toISOString(), root = q.rootId || q.id;
    var maxRev = readSheet(SHEETS.QUOTATIONS).filter(function (r) { return (r.rootId || r.id) === root; }).reduce(function (m, r) { return Math.max(m, Number(r.rev || 1)); }, 1);
    var cu = qtPartyRow_(q.customerId);
    var lc = qtLinesClean_(q.lines.map(function (l) { return { productId: l.productId, qty: l.qty, unitPrice: l.unitPrice }; }), cu, vatRate_());
    var n = { customerId: q.customerId, status: 'draft', rev: maxRev + 1, rootId: root, revisionOf: q.id, txNo: q.txNo, createdBy: user.id, createdAt: now,
      clientRef: req.clientRef ? String(req.clientRef).slice(0, 80) : null, lines: lc.error ? q.lines : lc.lines, vatRate: vatRate_(),
      terms: q.terms, validUntil: q.validUntil && q.validUntil >= todayRiyadh_() ? q.validUntil : addDays_(todayRiyadh_(), 30), note: q.note || '',
      editors: [user.id], updatedAt: now, updatedBy: user.id };
    n.totals = qtTotals_(n.lines); n.belowList = n.lines.some(function (l) { return l.belowList; });
    qtHistory_(n, user, 'revised', 'rev ' + (q.rev || 1) + ' → ' + n.rev);
    n = writeRow(SHEETS.QUOTATIONS, n);
    q.status = 'superseded'; q.supersededBy = n.id; q.updatedAt = now;
    qtHistory_(q, user, 'superseded', 'rev ' + n.rev);
    writeRow(SHEETS.QUOTATIONS, q);
    logAudit_('quote_revised', user.id, (n.txNo || n.id) + ' rev ' + n.rev);
    return { ok: true, quotation: qtOut_(n) };
  });
}

// ---- contracts ----
var CON_EDITABLE_ = ['contractDate', 'contractCity', 'startDate'];
function conEndDate_(c) { return c.startDate && c.terms ? addDays_(addMonths_(c.startDate, Number(c.terms.termMonths || 12)), -1) : ''; }
// the contract renews by itself for the same term (clause 14.2) until terminated: the end of the period running today
function conCurrentEnd_(c) {
  var end = conEndDate_(c), today = todayRiyadh_(), start = c.startDate, n = Number((c.terms || {}).termMonths || 12), guard = 0;
  while (end && end < today && guard++ < 200) { start = addMonths_(start, n); end = addDays_(addMonths_(start, n), -1); }
  return end;
}
function conState_(c) {
  if (c.status === 'approved' && c.startDate > todayRiyadh_()) return 'scheduled';
  if (c.status === 'approved') return 'active';
  return c.status;
}
var AR_DAYS_ = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
function arDate_(ymd) { return ymd ? ymd.slice(8, 10) + '/' + ymd.slice(5, 7) + '/' + ymd.slice(0, 4) : ''; }
function arNum_(n) { var x = Number(n || 0); return (Math.round(x * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
function arAddress_(a) {
  if (!a) return '';
  var p = [];
  if (a.buildingNo) p.push('مبنى رقم ' + a.buildingNo);
  if (a.street) p.push('شارع ' + a.street);
  if (a.district) p.push('حي ' + a.district);
  if (a.city) p.push('مدينة ' + a.city);
  if (a.postalCode) p.push('الرمز البريدي ' + a.postalCode);
  if (a.additionalNo) p.push('الرقم الإضافي ' + a.additionalNo);
  if (a.shortAddress) p.push('العنوان المختصر ' + a.shortAddress);
  return p.join(' – ');
}
function arTerm_(m) {
  m = Number(m || 0);
  if (m % 12 === 0) { var y = m / 12; return y === 1 ? 'سنة ميلادية واحدة' : y === 2 ? 'سنتان ميلاديتان' : '(' + y + ') سنوات ميلادية'; }
  return '(' + m + ') شهراً ميلادياً';
}
function cuParty_(cu) {
  var name = String(cu.legalName || cu.name || '').trim();
  if (/^(شركة|مؤسسة)/.test(name)) return name;
  return (cu.entityType === 'establishment' ? 'مؤسسة ' : 'شركة ') + name;
}
function conPartyTwo_(cu) {
  return { id: cu.id, code: cu.code || '', name: cu.name || '', legalName: cu.legalName || cu.name || '', entityType: cu.entityType || 'company',
    crNumber: cu.crNumber || '', unifiedNo: cu.unifiedNo || '', vatNumber: cu.vatNumber || '', phone: cu.phone || '', email: cu.email || '',
    contactName: cu.contactName || '', contactTitle: cu.contactTitle || '', contactPhone: cu.contactPhone || '', contactEmail: cu.contactEmail || '',
    address: { buildingNo: cu.buildingNo || '', street: cu.street || '', district: cu.district || '', city: cu.city || '', postalCode: cu.postalCode || '',
      additionalNo: cu.additionalNo || '', shortAddress: cu.shortAddress || '' } };
}
function conPartyOne_() {
  var co = companyProfile_();
  return { nameAr: co.nameAr || '', nameEn: co.nameEn || '', crNumber: co.crNumber || '', unifiedNo: co.unifiedNo || '', vatNumber: co.vatNumber || '',
    signatoryName: co.signatoryName || '', signatoryTitle: co.signatoryTitle || '', signatoryPhone: co.signatoryPhone || '',
    bankName: co.bankName || '', iban: co.iban || '', phone: co.phone || '', email: co.email || '',
    address: { buildingNo: co.buildingNo || '', street: co.street || '', district: co.district || '', city: co.city || '', postalCode: co.postalCode || '', additionalNo: co.additionalNo || '' } };
}
// every {{field}} of the template, from the two parties, the contract's terms and its lines
function conFieldValues_(c, p1, p2) {
  var t = c.terms || {}, box = function (on) { return on ? '( ✓ )' : '(   )'; };
  var payText = { monthly: 'الشهري', advance: 'المقدّم', on_delivery: 'عند التسليم' }[t.paymentMode] || '';
  var dayName = c.contractDate ? AR_DAYS_[new Date(c.contractDate + 'T00:00:00Z').getUTCDay()] : '';
  var lines = c.lines || [];
  return {
    contractDayName: dayName, contractDate: arDate_(c.contractDate), contractCity: c.contractCity || '',
    coNameAr: p1.nameAr, coCr: p1.crNumber, coUnified: p1.unifiedNo, coVat: p1.vatNumber, coAddress: arAddress_(p1.address),
    coSignatory: p1.signatoryName, coSignatoryTitle: p1.signatoryTitle, coSignatoryPhone: p1.signatoryPhone, coBank: p1.bankName, coIban: p1.iban,
    cuParty: cuParty_(p2), cuName: p2.legalName, cuCr: p2.crNumber, cuUnified: p2.unifiedNo, cuVat: p2.vatNumber || 'غير مسجّل',
    cuAddress: arAddress_(p2.address), cuPhone: p2.phone || p2.contactPhone, cuEmail: p2.email || p2.contactEmail,
    cuSignatory: p2.contactName, cuSignatoryTitle: p2.contactTitle,
    deliveryDays: t.deliveryDays, custodyCount: t.custodyCount, depositPerCylinder: arNum_(t.depositPerCylinder), returnDays: t.returnDays,
    priceRejectDays: t.priceRejectDays, paymentDays: t.paymentDays, paymentModeText: payText, suspendAfterDays: t.suspendAfterDays,
    termText: arTerm_(t.termMonths), startDate: arDate_(c.startDate), endDate: arDate_(conEndDate_(c)), renewNoticeDays: t.renewNoticeDays,
    cureDays: t.cureDays, convenienceDays: t.convenienceDays, forceNoticeDays: t.forceNoticeDays, forceMaxDays: t.forceMaxDays, disputeDays: t.disputeDays,
    deliveryPoints: t.deliveryPoints || '', capacitiesText: lines.map(function (l) { return l.name; }).join('، '),
    boxOwnFirst: box(t.ownership === 'first'), boxOwnSecond: box(t.ownership === 'second'),
    boxOrderDelegate: box(t.orderMode === 'delegate'), boxOrderPeriodic: box(t.orderMode === 'periodic'), orderDetails: t.orderDetails || '',
    boxPayMonthly: box(t.paymentMode === 'monthly'), boxPayAdvance: box(t.paymentMode === 'advance'), boxPayDelivery: box(t.paymentMode === 'on_delivery'),
    minQtyText: t.minQty ? String(t.minQty) : 'لا يوجد'
  };
}
// the template with every field filled; an empty field keeps the docx blank and is listed in `missing`
var CON_BLANK_ = '(        )';
function conRender_(tpl, vals) {
  var missing = {};
  function fill(s) {
    return String(s || '').replace(/\{\{(\w+)\}\}/g, function (m, f) {
      var v = hasOwn_(vals, f) ? vals[f] : '';
      if (v === '' || v == null) { missing[f] = 1; return CON_BLANK_; }
      return String(v);
    });
  }
  var blocks = tpl.blocks.map(function (b) { var o = { t: b.t, x: fill(b.x) }; if (b.y != null) o.y = fill(b.y); if (b.side) o.side = b.side; return o; });
  return { version: tpl.version, blocks: blocks, missing: Object.keys(missing) };
}
// fields a contract cannot be approved without (the customer's VAT number may honestly be absent,
// a minimum quantity and the order details are optional)
var CON_REQUIRED_ = ['contractDate', 'contractCity', 'coNameAr', 'coCr', 'coUnified', 'coVat', 'coAddress', 'coSignatory', 'coSignatoryTitle',
  'coBank', 'coIban', 'cuName', 'cuCr', 'cuAddress', 'cuSignatory', 'cuSignatoryTitle', 'startDate', 'deliveryPoints', 'capacitiesText'];
function conDoc_(c) {
  var p1 = c.partyOne || conPartyOne_(), p2 = c.partyTwo || conPartyTwo_(qtPartyRow_(c.customerId) || {});
  var vals = conFieldValues_(c, p1, p2);
  var doc = conRender_(conTemplate_(c.templateVersion), vals);
  doc.required = CON_REQUIRED_.filter(function (f) { return vals[f] === '' || vals[f] == null; });
  doc.partyOne = p1; doc.partyTwo = p2; doc.lines = c.lines || []; doc.totals = c.totals || null; doc.endDate = conEndDate_(c);
  return doc;
}
// canonical JSON (keys sorted) so the same snapshot always gives the same stamp
function canonJson_(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return '[' + v.map(canonJson_).join(',') + ']';
  return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canonJson_(v[k]); }).join(',') + '}';
}
function conStampKey_() {
  var k = PropertiesService.getScriptProperties().getProperty('CONTRACT_STAMP_KEY');
  if (!k) { k = Utilities.getUuid() + Utilities.getUuid(); setScriptProp_('CONTRACT_STAMP_KEY', k); }
  return k;
}
function hexOf_(bytes) { return bytes.map(function (b) { var x = (b + 256) % 256; return (x < 16 ? '0' : '') + x.toString(16); }).join(''); }
function conStampHash_(snapshot) { return hexOf_(Utilities.computeHmacSha256Signature(canonJson_(snapshot), conStampKey_())); }

function conOut_(c, withDoc) {
  var o = JSON.parse(JSON.stringify(c));
  o.state = conState_(c); o.endDate = conEndDate_(c);
  if (c.status === 'approved') o.currentEnd = conCurrentEnd_(c);
  if (withDoc) o.doc = c.snapshot ? { version: c.snapshot.templateVersion, blocks: c.snapshot.blocks, missing: [], required: [], partyOne: c.snapshot.partyOne,
    partyTwo: c.snapshot.partyTwo, lines: c.snapshot.lines, totals: c.snapshot.totals, endDate: c.snapshot.endDate } : conDoc_(c);
  delete o.snapshot;
  return o;
}
function actionListContracts_(req, user) {
  if (!qtCanRead_(user)) return { ok: false, error: 'forbidden' };
  var rows = readSheet(SHEETS.CONTRACTS).filter(function (c) { return !req.customerId || c.customerId === req.customerId; });
  return { ok: true, contracts: rows.map(function (c) { var o = conOut_(c, false); delete o.history; return o; }) };
}
function actionGetContract_(req, user) {
  if (!qtCanRead_(user)) return { ok: false, error: 'forbidden' };
  var c = getById_(SHEETS.CONTRACTS, req.id);
  if (!c) return { ok: false, error: 'not_found' };
  var out = conOut_(c, true);
  out.versions = readSheet(SHEETS.CONTRACTS).filter(function (r) { return (r.rootId || r.id) === (c.rootId || c.id); })
    .sort(function (a, b) { return Number(a.version || 1) - Number(b.version || 1); }).map(function (r) { return { id: r.id, version: r.version || 1, state: conState_(r), approvedAt: r.approvedAt || null }; });
  out.canApprove = CON_APPROVE_ROLES_.indexOf(user.role) >= 0 && !conParties_(c)[user.id];
  if (c.status === 'approved') out.stampValid = conVerifySnapshot_(c);
  return { ok: true, contract: out };
}
function conParties_(c) { return qtParties_(c); }
function actionCreateContract_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  return withCashLock_(function () {
    var again = qtFind_(req.clientRef, user.id, SHEETS.CONTRACTS);
    if (again && again.status !== 'cancelled') return { ok: true, contract: conOut_(again, false), already: true };
    var q = getById_(SHEETS.QUOTATIONS, String(req.quotationId || ''));
    if (!q) return { ok: false, error: 'not_found' };
    if (q.status === 'converted') return { ok: false, error: 'already_converted', contractId: q.convertedTo || null };
    if (q.status !== 'accepted') return { ok: false, error: 'quote_not_accepted' };
    var cu = qtPartyRow_(q.customerId);
    if (!cu) return { ok: false, error: 'unknown_customer' };
    var open = readSheet(SHEETS.CONTRACTS).filter(function (c) { return c.customerId === cu.id && (c.status === 'draft' || c.status === 'pending'); })[0];
    if (open) return { ok: false, error: 'contract_open', contractId: open.id, contractNo: open.txNo || '' };
    var now = new Date().toISOString(), today = todayRiyadh_();
    var c = { customerId: cu.id, quotationId: q.id, quotationNo: q.txNo || '', quotationRev: q.rev || 1, status: 'draft', version: 1,
      templateVersion: conTemplate_().version, contractDate: today, contractCity: (companyProfile_().city || 'الرياض'), startDate: today,
      terms: ccDefaultPoints_(cu, JSON.parse(JSON.stringify(q.terms || CON_TERM_DEFAULTS_))), lines: q.lines, totals: q.totals, vatRate: q.vatRate,
      createdBy: user.id, createdAt: now, editors: [user.id], updatedAt: now, updatedBy: user.id, clientRef: req.clientRef ? String(req.clientRef).slice(0, 80) : null };
    qtHistory_(c, user, 'created', 'from ' + (q.txNo || q.id) + ' rev ' + (q.rev || 1));
    c = writeRow(SHEETS.CONTRACTS, qtNumber_(SHEETS.CONTRACTS, c));
    if (!c.rootId) { c.rootId = c.id; c = writeRow(SHEETS.CONTRACTS, c); }
    q.status = 'converted'; q.convertedTo = c.id; q.convertedAt = now; q.updatedAt = now;
    qtHistory_(q, user, 'converted', c.txNo || c.id);
    writeRow(SHEETS.QUOTATIONS, q);
    logAudit_('contract_created', user.id, (c.txNo || c.id) + ' from ' + (q.txNo || q.id));
    return { ok: true, contract: conOut_(c, true) };
  });
}
function actionSaveContract_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  var d = req.contract || {};
  return withCashLock_(function () {
    var c = getById_(SHEETS.CONTRACTS, String(d.id || ''));
    if (!c) return { ok: false, error: 'not_found' };
    if (c.status !== 'draft') return { ok: false, error: 'contract_locked' };
    for (var i = 0; i < CON_EDITABLE_.length; i++) {
      var k = CON_EDITABLE_[i];
      if (!hasOwn_(d, k)) continue;
      var v = String(d[k] == null ? '' : d[k]).trim().slice(0, 120);
      if ((k === 'contractDate' || k === 'startDate') && !ymdOk_(v)) return { ok: false, error: 'invalid_date', field: k };
      c[k] = v;
    }
    if (d.terms) { var tc = conTermsClean_(d.terms, c.terms); if (tc.error) return { ok: false, error: tc.error, field: tc.field }; c.terms = tc.terms; }
    c.updatedAt = new Date().toISOString(); c.updatedBy = user.id;
    if ((c.editors || []).indexOf(user.id) < 0) c.editors = (c.editors || []).concat([user.id]);
    qtHistory_(c, user, 'edited');
    c = writeRow(SHEETS.CONTRACTS, c);
    logAudit_('contract_edited', user.id, c.txNo || c.id);
    return { ok: true, contract: conOut_(c, true) };
  });
}
function conTransition_(req, fn) {
  return withCashLock_(function () {
    var c = getById_(SHEETS.CONTRACTS, String(req.id || ''));
    if (!c) return { ok: false, error: 'not_found' };
    var res = fn(c);
    if (res) return res;
    c.updatedAt = new Date().toISOString();
    c = writeRow(SHEETS.CONTRACTS, c);
    return { ok: true, contract: conOut_(c, true) };
  });
}
function actionSubmitContract_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  return conTransition_(req, function (c) {
    if (c.status !== 'draft') return { ok: false, error: 'contract_locked' };
    var doc = conDoc_(c);
    if (doc.required.length) return { ok: false, error: 'contract_incomplete', fields: doc.required };
    c.status = 'pending'; c.submittedBy = user.id; c.submittedAt = new Date().toISOString();
    qtHistory_(c, user, 'submitted', qtNoteOf_(req));
    logAudit_('contract_submitted', user.id, (c.txNo || c.id) + ' v' + c.version);
    qtNotify_('contract_approve', c);
  });
}
function actionDecideContract_(req, user) {
  if (CON_APPROVE_ROLES_.indexOf(user.role) < 0) return { ok: false, error: 'forbidden' };
  var decision = String(req.decision || ''), note = qtNoteOf_(req);
  if (['approve', 'reject'].indexOf(decision) < 0) return { ok: false, error: 'invalid_input' };
  if (decision === 'reject' && !note) return { ok: false, error: 'reason_required' };
  return conTransition_(req, function (c) {
    if (c.status !== 'pending') return { ok: false, error: 'contract_not_pending' };
    if (conParties_(c)[user.id]) return { ok: false, error: 'conflict_of_interest' };
    var now = new Date().toISOString();
    if (decision === 'reject') {
      c.status = 'draft'; c.lastReturn = { by: user.id, at: now, reason: note }; c.submittedBy = null; c.submittedAt = null;
      qtHistory_(c, user, 'returned', note);
      logAudit_('contract_returned', user.id, (c.txNo || c.id) + ' ' + note);
      qtNotify_('contract_returned', c);
      return null;
    }
    // freeze: the parties as they are now, the text as it reads now, the prices, and the stamp over all of it
    var cu = qtPartyRow_(c.customerId);
    if (!cu) return { ok: false, error: 'unknown_customer' };
    c.partyOne = conPartyOne_(); c.partyTwo = conPartyTwo_(cu);
    var doc = conDoc_(c);
    if (doc.required.length) { delete c.partyOne; delete c.partyTwo; return { ok: false, error: 'contract_incomplete', fields: doc.required }; }
    var approver = getById_(SHEETS.USERS, user.id) || user;
    c.snapshot = { no: c.txNo || c.id, version: c.version || 1, templateVersion: doc.version, blocks: doc.blocks, partyOne: doc.partyOne, partyTwo: doc.partyTwo,
      lines: doc.lines, totals: doc.totals, terms: c.terms, contractDate: c.contractDate, contractCity: c.contractCity, startDate: c.startDate, endDate: doc.endDate,
      quotationNo: c.quotationNo || '', approvedBy: user.id, approvedByName: approver.name || '', approvedAt: now };
    c.stamp = { alg: 'HMAC-SHA256', hash: conStampHash_(c.snapshot), at: now, by: user.id, byName: approver.name || '', sealFileId: config_().contractSealFileId || null };
    c.status = 'approved'; c.approvedBy = user.id; c.approvedAt = now; c.approvalNote = note;
    qtHistory_(c, user, 'approved', note);
    if (c.amendmentOf) {
      var prev = getById_(SHEETS.CONTRACTS, c.amendmentOf);
      if (prev && prev.status === 'approved') { prev.status = 'superseded'; prev.supersededBy = c.id; prev.updatedAt = now; qtHistory_(prev, user, 'superseded', 'v' + c.version); writeRow(SHEETS.CONTRACTS, prev); }
    }
    logAudit_('contract_approved', user.id, (c.txNo || c.id) + ' v' + c.version + ' ' + c.stamp.hash.slice(0, 16));
    qtNotify_('contract_approved', c);
    return null;
  });
}
// an approved contract is never edited: its change is a new version, approved again
function actionAmendContract_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  return withCashLock_(function () {
    var c = getById_(SHEETS.CONTRACTS, String(req.id || ''));
    if (!c) return { ok: false, error: 'not_found' };
    if (c.status !== 'approved') return { ok: false, error: 'contract_not_approved' };
    var open = readSheet(SHEETS.CONTRACTS).filter(function (r) { return r.amendmentOf === c.id && (r.status === 'draft' || r.status === 'pending'); })[0];
    if (open) return { ok: true, contract: conOut_(open, true), already: true };
    var now = new Date().toISOString();
    var n = { customerId: c.customerId, quotationId: c.quotationId, quotationNo: c.quotationNo, quotationRev: c.quotationRev, status: 'draft',
      version: Number(c.version || 1) + 1, rootId: c.rootId || c.id, amendmentOf: c.id, txNo: c.txNo, templateVersion: conTemplate_().version,
      contractDate: todayRiyadh_(), contractCity: c.contractCity, startDate: c.startDate, terms: c.terms, lines: c.lines, totals: c.totals, vatRate: c.vatRate,
      createdBy: user.id, createdAt: now, editors: [user.id], updatedAt: now, updatedBy: user.id };
    qtHistory_(n, user, 'amendment', qtNoteOf_(req) || ('v' + c.version + ' → v' + n.version));
    n = writeRow(SHEETS.CONTRACTS, n);
    logAudit_('contract_amendment', user.id, (n.txNo || n.id) + ' v' + n.version);
    return { ok: true, contract: conOut_(n, true) };
  });
}
function actionTerminateContract_(req, user) {
  if (CON_APPROVE_ROLES_.indexOf(user.role) < 0) return { ok: false, error: 'forbidden' };
  var note = qtNoteOf_(req);
  if (!note) return { ok: false, error: 'reason_required' };
  var on = String(req.date || todayRiyadh_());
  if (!ymdOk_(on)) return { ok: false, error: 'invalid_date' };
  return conTransition_(req, function (c) {
    if (c.status !== 'approved') return { ok: false, error: 'contract_not_approved' };
    c.status = 'terminated'; c.terminatedBy = user.id; c.terminatedAt = new Date().toISOString(); c.terminatedOn = on; c.terminateReason = note;
    qtHistory_(c, user, 'terminated', note);
    logAudit_('contract_terminated', user.id, (c.txNo || c.id) + ' ' + on + ' ' + note);
  });
}
function actionCancelContract_(req, user) {
  if (!qtCanDraft_(user)) return { ok: false, error: 'forbidden' };
  var note = qtNoteOf_(req);
  if (!note) return { ok: false, error: 'reason_required' };
  return conTransition_(req, function (c) {
    if (c.status !== 'draft') return { ok: false, error: 'contract_locked' };
    c.status = 'cancelled'; c.cancelledBy = user.id; c.cancelledAt = new Date().toISOString(); c.cancelReason = note;
    qtHistory_(c, user, 'cancelled', note);
    logAudit_('contract_cancelled', user.id, (c.txNo || c.id) + ' ' + note);
    // a first version cancelled gives its quotation back, so it can be converted again
    if (!c.amendmentOf && c.quotationId) {
      var q = getById_(SHEETS.QUOTATIONS, c.quotationId);
      if (q && q.status === 'converted' && q.convertedTo === c.id) { q.status = 'accepted'; q.convertedTo = null; qtHistory_(q, user, 'unconverted', note); writeRow(SHEETS.QUOTATIONS, q); }
    }
  });
}
// the stored stamp matches the stored snapshot (a row changed outside the app would not)
function conVerifySnapshot_(c) {
  if (!c || !c.snapshot || !c.stamp || !c.stamp.hash) return false;
  return safeEq_(conStampHash_(c.snapshot), String(c.stamp.hash));
}
// Public: the QR on a printed contract opens the app with ?verify=<no>.<version>&h=<stamp>. Only
// a holder of the stamp (the paper itself) can ask, and the answer is the number, the parties'
// names, the dates and the state, nothing else.
function actionVerifyContract_(req) {
  var no = String(req.no || '').slice(0, 40), h = String(req.h || '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 64), v = Number(req.version || 0);
  if (!no || h.length !== 64) return { ok: true, valid: false };
  var c = readSheetRO_(SHEETS.CONTRACTS).filter(function (r) { return r.txNo === no && Number(r.version || 1) === (v || Number(r.version || 1)) && r.stamp && r.snapshot; })
    .filter(function (r) { return safeEq_(String(r.stamp.hash), h); })[0];
  if (!c || !conVerifySnapshot_(c)) return { ok: true, valid: false };
  var s = c.snapshot;
  return { ok: true, valid: true, contract: { no: s.no, version: s.version, partyOne: s.partyOne.nameAr, partyTwo: s.partyTwo.legalName,
    contractDate: s.contractDate, startDate: s.startDate, endDate: s.endDate, approvedAt: s.approvedAt, state: conState_(c), currentEnd: c.status === 'approved' ? conCurrentEnd_(c) : null } };
}

// ---- the company seal (an image the admin uploads; private storage, never public) ----
function actionUploadCompanySeal_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var mime = String(req.mime || '').toLowerCase();
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) return { ok: false, error: 'invalid_file' };
  var b64 = String(req.fileBase64 || '');
  if (!b64 || b64.length > 2000000) return { ok: false, error: 'invalid_file' };
  var id = saveDepositSlip_(b64, 'company-seal.' + mime.split('/')[1], mime);
  return withCashLock_(function () {
    var cfg = configRW_(), was = cfg.contractSealFileId || '';
    cfg.contractSealFileId = id;
    writeRow(SHEETS.CONFIG, cfg);
    logAudit_('company_seal', user.id, (was ? 'replaced ' + was + ' → ' : 'set ') + id);
    return { ok: true, sealFileId: id };
  });
}
function actionGetSealImage_(req, user) {
  if (!qtCanRead_(user)) return { ok: false, error: 'forbidden' };
  var id = String(req.fileId || config_().contractSealFileId || '');
  if (!id) return { ok: true, none: true };
  var known = id === config_().contractSealFileId || readSheet(SHEETS.CONTRACTS).some(function (c) { return c.stamp && c.stamp.sealFileId === id; });
  if (!known) return { ok: false, error: 'forbidden' };
  var file = DriveApp.getFileById(id);
  return { ok: true, fileId: id, base64: Utilities.base64Encode(file.getBlob().getBytes()), mime: file.getMimeType() };
}

// ---- what waits on whom (myPendingActions) ----
function qtPendingItems_(user, add) {
  if (!qtCanRead_(user)) return;
  var today = todayRiyadh_();
  if (QT_APPROVE_ROLES_.indexOf(user.role) >= 0) readSheetRO_(SHEETS.QUOTATIONS).forEach(function (q) {
    if (q.status === 'pending' && qtState_(q) !== 'expired' && !qtParties_(q)[user.id]) add('quote_approve', { count: 1, amount: q.totals ? q.totals.total : 0, refId: q.id, customerId: q.customerId, since: q.submittedAt });
  });
  if (qtCanDraft_(user)) readSheetRO_(SHEETS.QUOTATIONS).forEach(function (q) {
    if (q.status === 'rejected' && q.createdBy === user.id) add('quote_returned', { count: 1, refId: q.id, customerId: q.customerId, since: q.rejectedAt });
  });
  readSheetRO_(SHEETS.CONTRACTS).forEach(function (c) {
    if (c.status === 'pending' && CON_APPROVE_ROLES_.indexOf(user.role) >= 0 && !conParties_(c)[user.id]) add('contract_approve', { count: 1, refId: c.id, customerId: c.customerId, since: c.submittedAt });
    if (c.status === 'draft' && c.lastReturn && c.createdBy === user.id) add('contract_returned', { count: 1, refId: c.id, customerId: c.customerId, since: c.lastReturn.at });
    if (c.status === 'approved' && qtCanDraft_(user)) {
      var end = conCurrentEnd_(c), notice = Number((c.terms || {}).renewNoticeDays || 30);
      // the last day to send a notice of non-renewal is coming: decide renew or not
      if (end && addDays_(end, -notice - 14) <= today && today <= addDays_(end, -notice)) add('contract_renewal', { count: 1, refId: c.id, customerId: c.customerId, since: addDays_(end, -notice - 14), due: addDays_(end, -notice) });
    }
  });
  if (custCanWrite_(user)) {
    try {
      var bal = actionCustomerBalances_({}, user);
      var custs = Object.create(null); readSheetRO_(SHEETS.CUSTOMERS).forEach(function (c) { custs[c.id] = c; });
      var coBal = Object.create(null);
      (bal.balances || []).forEach(function (b) { var c0 = custs[b.customerId]; if (c0 && c0.companyId) coBal[c0.companyId] = (coBal[c0.companyId] || 0) + Number(b.balance || 0); });
      ccAll_().forEach(function (co) {
        if (co.creditLimit == null || co.creditLimit === '' || !(coBal[co.id] > Number(co.creditLimit) + 0.004)) return;
        add('credit_over_limit', { count: 1, amount: r2_(coBal[co.id] - Number(co.creditLimit)), refId: co.id, customerId: co.id, company: true });
      });
      (bal.balances || []).forEach(function (b) {
        var c = custs[b.customerId]; if (!c || c.companyId || c.creditLimit == null || c.creditLimit === '') return;
        if (Number(b.balance || 0) > Number(c.creditLimit) + 0.004) add('credit_over_limit', { count: 1, amount: r2_(Number(b.balance) - Number(c.creditLimit)), refId: c.id, customerId: c.id });
      });
    } catch (e) { console.error('credit limit: ' + e); }
  }
}
// mail and push to the people the next step waits on (best effort, after the lock)
function qtNotify_(kind, row) {
  try {
    afterCashLock_(function () {
      var users = readSheet(SHEETS.USERS).filter(function (u) { return u.active !== false; });
      var to = [];
      if (kind === 'quote_approve') to = users.filter(function (u) { return QT_APPROVE_ROLES_.indexOf(u.role) >= 0 && !qtParties_(row)[u.id]; });
      else if (kind === 'contract_approve') to = users.filter(function (u) { return CON_APPROVE_ROLES_.indexOf(u.role) >= 0 && !conParties_(row)[u.id]; });
      else to = users.filter(function (u) { return u.id === row.createdBy; });
      var cu = qtPartyRow_(row.customerId) || {};
      var no = (row.txNo || '') + (row.rev > 1 ? ' R' + row.rev : '') + (row.version > 1 ? ' v' + row.version : '');
      var txt = { quote_approve: ['عرض سعر بانتظار اعتمادك', 'A quotation waits for your approval'], contract_approve: ['عقد بانتظار اعتمادك', 'A contract waits for your approval'],
        quote_approved: ['تم اعتماد عرض السعر', 'Quotation approved'], quote_rejected: ['أُعيد عرض السعر', 'Quotation rejected'],
        contract_approved: ['تم اعتماد العقد وختمه', 'Contract approved and stamped'], contract_returned: ['أُعيد العقد للتعديل', 'Contract returned for changes'] }[kind] || ['', ''];
      to.forEach(function (u) {
        if (typeof nmReach_ === 'function' && !nmReach_(u)) return;
        var ar = userLang_(u) === 'ar', subj = (ar ? txt[0] : txt[1]) + ' — ' + no + ' — ' + (cu.name || '');
        try { sendMail_(u.email, subj, subj); } catch (e1) { console.error('qt mail: ' + e1); }
        try { if (typeof pushTo_ === 'function') pushTo_(u.id, { title: subj, body: cu.name || '', open: kind, tag: 'bgc-' + row.id, lang: ar ? 'ar' : 'en', dir: ar ? 'rtl' : 'ltr' }); } catch (e2) {}
      });
    });
  } catch (e) { console.error('qt notify: ' + e); }
}

// the contract in force per customer (approved, started or scheduled, not superseded or terminated):
// its number, version, dates and prices, for listMeta
function qtActiveContracts_() {
  var out = Object.create(null);
  readSheetRO_(SHEETS.CONTRACTS).forEach(function (c) {
    if (c.status !== 'approved') return;
    var prev = out[c.customerId];
    if (prev && prev.version > Number(c.version || 1)) return;
    var prices = {}; (c.lines || []).forEach(function (l) { prices[l.productId] = l.unitPrice; });
    var rec = { id: c.id, no: c.txNo || '', version: Number(c.version || 1), state: conState_(c), startDate: c.startDate, end: conCurrentEnd_(c), prices: prices,
      paymentMode: (c.terms || {}).paymentMode || '', paymentDays: (c.terms || {}).paymentDays, companyId: ccGet_(c.customerId) ? c.customerId : null };
    out[c.customerId] = rec;
  });
  // a company's contract also governs each of its branches (a branch's own one, from before it joined, gives way)
  var custs = readSheetRO_(SHEETS.CUSTOMERS);
  safeOwnKeys_(out).forEach(function (pid) { if (!out[pid].companyId) return; custs.forEach(function (b) { if (b.companyId === pid) out[b.id] = out[pid]; }); });
  return out;
}
