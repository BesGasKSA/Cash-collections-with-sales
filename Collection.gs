/**
 * Collection.gs — the actual cash-collection domain: daily figures per
 * source (store / car / pos), the handoff+confirm approval chain
 * (location -> cluster -> collector -> bank deposit), disputes, sales
 * reporting, and dashboards. See CLAUDE.md for the formula and chain.
 */

// ---------- Lookups scoped to the hierarchy ----------

function storeOfManager_(userId) {
  var rows = readSheet(SHEETS.STORES);
  for (var i = 0; i < rows.length; i++) if (rows[i].storeManagerUserId === userId) return rows[i];
  return null;
}

function storeOfLocation_(locationId) {
  var rows = readSheet(SHEETS.STORES);
  for (var i = 0; i < rows.length; i++) if (rows[i].locationId === locationId) return rows[i];
  return null;
}

// location_to_cluster/cluster_to_collector handoffs carry clusterId
// directly; a car_to_location handoff only carries locationId, so its
// cluster (for escalation-recipient purposes) has to be resolved one hop
// up through the location instead.
// The collector a handover concerns, for alerts: the one it is addressed to,
// or the collector of the branch it came from.
function collectorForHandoff_(handoff) {
  if (handoff.kind === 'cluster_to_collector' || handoff.kind === 'collector_to_collector') return handoff.toUserId;
  if (handoff.locationId) return branchCollector_(handoff.locationId);
  if (handoff.kind === 'deposit' && userHasRole_(handoff.fromUserId, 'collector')) return handoff.fromUserId;
  var c = handoff.clusterId ? getById_(SHEETS.CLUSTERS, handoff.clusterId) : null;
  return c ? c.collectorUserId : null;
}

function clusterIdForHandoff_(handoff) {
  if (handoff.clusterId) return handoff.clusterId;
  if (handoff.locationId) {
    var loc = getById_(SHEETS.LOCATIONS, handoff.locationId);
    if (loc) return loc.clusterId;
  }
  return null;
}

function clusterManagerOwnsCluster_(userId, clusterId) {
  var c = getById_(SHEETS.CLUSTERS, clusterId);
  if (!c || c.clusterManagerUserId !== userId) return false;
  // working in one of several areas: the others are out of reach for this request
  var area = activeAreaOf_(userId);
  return !area || area === clusterId;
}

// Who collects a branch's cash: its own collector, or — for a branch saved
// before collectors moved from areas to branches — its area's collector.
function branchCollector_(locationId) {
  var loc = getById_(SHEETS.LOCATIONS, locationId);
  if (!loc) return null;
  if (loc.collectorUserId) return loc.collectorUserId;
  var c = loc.clusterId ? getById_(SHEETS.CLUSTERS, loc.clusterId) : null;
  return c && c.collectorUserId ? c.collectorUserId : null;
}

// `date` (2027-01-02): the branch the car or machine belonged to on that day; without one, where it is now
function resolveSourceLocation_(sourceType, sourceId, date) {
  if (sourceType === 'store') {
    var s = getById_(SHEETS.STORES, sourceId);
    return s ? s.locationId : null;
  }
  if (sourceType === 'car') {
    var c = getById_(SHEETS.CARS, sourceId);
    return c ? trailAt_(c, date).locationId : null;
  }
  if (sourceType === 'pos') {
    var p = getById_(SHEETS.POS, sourceId);
    if (!p) return null;
    p = trailAt_(p, date);
    if (p.ownerType === 'store') {
      var st = getById_(SHEETS.STORES, p.ownerId);
      return st ? st.locationId : null;
    }
    if (p.ownerType === 'car') {
      var cr = getById_(SHEETS.CARS, p.ownerId);
      return cr ? trailAt_(cr, date).locationId : null;
    }
  }
  return null;
}

// A branch is active unless it is set inactive: rows saved before the status
// existed have no `active` and count as active (2026-11-25). An inactive branch
// takes no new transactions; cash already on its way up the chain still moves.
function branchInactive_(locationId) {
  var loc = locationId ? getById_(SHEETS.LOCATIONS, locationId) : null;
  return !!(loc && loc.active === false);
}

function checkEntryScope_(user, sourceType, sourceId, date, at) {
  // `at`: the branch a day being corrected is already on file at; it stays there
  var locationId = at || resolveSourceLocation_(sourceType, sourceId, date);
  if (!locationId) return { ok: false, error: 'not_found' };
  // an inactive branch takes no transactions, from anyone (2026-11-25)
  if (branchInactive_(locationId)) return { ok: false, error: 'branch_inactive' };

  if (user.role === 'admin') return { ok: true, locationId: locationId };

  if (user.role === 'store_manager') {
    var store = storeOfManager_(user.id);
    if (!store || store.locationId !== locationId) return { ok: false, error: 'forbidden' };
    return { ok: true, locationId: locationId };
  }

  // An area manager enters data for every branch in their own area — the
  // store, its cars and its POS machines — because branches that cannot use
  // the app themselves report their day to them. Deliberately wider than it
  // used to be (it used to be bulk-upload-only, behind a feature toggle),
  // and still bounded by the area they actually manage.
  if (user.role === 'cluster_manager') {
    var loc = getById_(SHEETS.LOCATIONS, locationId);
    if (!loc || !clusterManagerOwnsCluster_(user.id, loc.clusterId)) return { ok: false, error: 'forbidden' };
    return { ok: true, locationId: locationId };
  }

  // A branch worker (2026-09-29) enters the day for the POS device they hold
  // at the counter, nothing else; the branch manager hands that cash over.
  if (user.role === 'branch_worker') {
    if (sourceType !== 'pos') return { ok: false, error: 'forbidden' };
    var bwPos = getById_(SHEETS.POS, sourceId);
    if (!bwPos || trailAt_(bwPos, date || todayRiyadh_()).assignedUserId !== user.id) return { ok: false, error: 'forbidden' };
    return { ok: true, locationId: locationId };
  }

  if (user.role === 'driver') {
    if (sourceType === 'car') {
      var car = getById_(SHEETS.CARS, sourceId);
      // whoever drove it that day: a transfer from tomorrow changes nothing today (2027-01-02)
      if (!car || trailAt_(car, date || todayRiyadh_()).driverUserId !== user.id) return { ok: false, error: 'forbidden' };
      return { ok: true, locationId: locationId };
    }
    if (sourceType === 'pos') {
      var pos = getById_(SHEETS.POS, sourceId);
      if (!pos || trailAt_(pos, date || todayRiyadh_()).assignedUserId !== user.id) return { ok: false, error: 'forbidden' };
      return { ok: true, locationId: locationId };
    }
    return { ok: false, error: 'forbidden' };
  }

  return { ok: false, error: 'forbidden' };
}

// ---------- Daily entries ----------

// A delivery fee is charged for delivering something that was sold — it
// can never stand alone. Shared by both the single-entry and bulk-import
// paths below: `siblingHasSale` lets a caller vouch that another row in
// the very same submission already carries the cash/POS sale (the normal
// case for "product mode", where the sale and its delivery fee are split
// across two separate product lines/entries in one batch); failing that,
// there must already be an entry on file for this exact source+date that
// sold something, or the delivery fee is rejected outright.
function deliveryNeedsSale_(sourceType, sourceId, date, cashSales, posSales, siblingHasSale, creditSales) {
  if (Number(cashSales || 0) > 0 || Number(posSales || 0) > 0 || Number(creditSales || 0) > 0) return true;
  if (siblingHasSale) return true;
  return readSheet(SHEETS.ENTRIES).some(function (e) {
    return !e.voided && e.sourceType === sourceType && e.sourceId === sourceId && e.date === date &&
      (Number(e.cashSales || 0) > 0 || Number(e.posSales || 0) > 0 || Number(e.creditSales || 0) > 0);
  });
}

// The three non-sales money movements share one validator, used by both the
// single-entry form and the bulk import — two copies of these rules would
// drift the moment one of them changed.
//
// Why a reason is mandatory: an unexplained amount on either side is exactly
// the thing the approval chain exists to prevent. The item comes from admin
// master data (income_items / expense_items) so the report can group it; the
// note says what actually happened.
// A credit line names a customer from the list, and may list what was
// taken. Settles the row in place, for both the form and the file import:
// items are checked and their total becomes creditSales (a different amount
// sent alongside is refused), and the customer — by id from the picker, or
// by number or name from a file — is resolved to the record, with a copy of
// its name kept on the row. The cash formula is unchanged: the items only say
// what the credit amount was made of.
function settleCredit_(r) {
  var items = r.creditItems;
  var clean = [];
  if (items != null && items !== '') {
    if (!Array.isArray(items) || items.length > 50) return 'invalid_input';
    var total = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      var p = it.productId ? getById_(SHEETS.PRODUCTS, it.productId) : null;
      if (!p || p.active === false) return 'invalid_product';
      var q = Number(it.qty), up = Number(it.unitPrice);
      if (!isFinite(q) || q <= 0) return 'invalid_qty';
      if (!isFinite(up) || up < 0) return 'invalid_price';
      if (p.priceLocked && p.unitPrice != null && p.unitPrice !== '' && Math.abs(up - Number(p.unitPrice)) > 0.005) return 'price_locked';
      var amt = Math.round(q * up * 100) / 100;
      clean.push({ productId: p.id, qty: q, unitPrice: up, amount: amt });
      total += amt;
    }
    total = Math.round(total * 100) / 100;
    if (clean.length) {
      if (r.creditSales != null && r.creditSales !== '' && Number(r.creditSales) !== 0 && Math.abs(Number(r.creditSales) - total) > 0.01) return 'credit_items_mismatch';
      r.creditSales = total;
    }
  }
  r.creditItems = clean.length ? clean : null;
  r.creditDeliveryFee = 0;
  r.creditCommission = 0;
  if (!(Number(r.creditSales || 0) > 0)) { r.creditCustomerId = null; return null; }
  var c;
  if (r.creditCustomerId) {
    c = getById_(SHEETS.CUSTOMERS, r.creditCustomerId);
    if (!c) return 'invalid_customer';
  } else {
    if (!String(r.creditCustomer || '').trim()) return 'customer_required';
    c = findCustomer_(r.creditCustomer);
    if (!c) return 'unknown_customer';
  }
  if (c.active === false) return 'invalid_customer';
  r.creditCustomerId = c.id;
  r.creditCustomer = c.name;
  // The customer's delivery fee per unit, on the units this line took. The
  // server works it out; whatever the client sent is replaced.
  // The fee is an addition to the cash owed, never a deduction; the driver's
  // commission per unit is a deduction.
  var fees = c.deliveryFees || {}, coms = c.commissions || {}, fee = 0, com = 0;
  (r.creditItems || []).forEach(function (it) {
    var per = hasOwn_(fees, it.productId) ? Number(fees[it.productId]) : 0;
    if (per > 0) { it.deliveryFee = Math.round(it.qty * per * 100) / 100; fee += it.deliveryFee; }
    var cm = hasOwn_(coms, it.productId) ? Number(coms[it.productId]) : 0;
    if (cm > 0) { it.commission = Math.round(it.qty * cm * 100) / 100; com += it.commission; }
  });
  r.creditDeliveryFee = Math.round(fee * 100) / 100;
  r.creditCommission = Math.round(com * 100) / 100;
  return null;
}

// A sale through a channel (the Souq Gas app): the channel's delivery fee and
// driver commission per unit, on this row's quantity. The server works both
// out; whatever the client sent is replaced.
function settleChannel_(r) {
  r.channelDeliveryFee = 0; r.channelCommission = 0;
  // Part of a line through a channel (2026-09-29, the simpler way): the line
  // keeps its whole quantity, and channelQtys says how much of it went
  // through each channel; the fee and commission follow that part only.
  var map = r.channelQtys;
  // The driver's commission per unit changes from day to day (2026-09-30):
  // channelComRates {channelId: per unit} on the line replaces the channel's
  // standard rate for that line only; the delivery fee keeps its rate.
  var ov = r.channelComRates, ovClean = null;
  if (ov != null && ov !== '') {
    if (typeof ov !== 'object' || Array.isArray(ov)) return 'invalid_input';
    ovClean = {};
    var ok = safeOwnKeys_(ov);
    if (ok.length > 10) return 'invalid_input';
    for (var j = 0; j < ok.length; j++) {
      if (ov[ok[j]] === '' || ov[ok[j]] == null) continue;
      var rate = Number(ov[ok[j]]);
      if (!isFinite(rate) || rate < 0 || rate > 100000) return 'invalid_amount';
      ovClean[ok[j]] = Math.round(rate * 1000) / 1000;
    }
    if (!Object.keys(ovClean).length) ovClean = null;
  }
  r.channelComRates = ovClean;
  if (map != null && map !== '') {
    if (typeof map !== 'object' || Array.isArray(map)) return 'invalid_input';
    var keys = safeOwnKeys_(map), clean = {}, part = 0, fee0 = 0, com0 = 0;
    if (keys.length > 10) return 'invalid_input';
    for (var i = 0; i < keys.length; i++) {
      var cq = Number(map[keys[i]]);
      if (!isFinite(cq) || cq < 0) return 'invalid_qty';
      if (!(cq > 0)) continue;
      var c0 = getById_(SHEETS.CHANNELS, keys[i]);
      if (!c0 || c0.active === false) return 'invalid_channel';
      clean[keys[i]] = cq; part += cq;
      if (r.productId) {
        fee0 += Math.round(cq * Number((c0.deliveryFees || {})[r.productId] || 0) * 100) / 100;
        var comRate = ovClean && hasOwn_(ovClean, keys[i]) ? ovClean[keys[i]] : Number((c0.commissions || {})[r.productId] || 0);
        com0 += Math.round(cq * comRate * 100) / 100;
      }
    }
    if (part > Number(r.qty || 0) + 1e-9) return 'channel_qty_exceeds';
    r.channelQtys = Object.keys(clean).length ? clean : null;
    r.channelDeliveryFee = Math.round(fee0 * 100) / 100;
    r.channelCommission = Math.round(com0 * 100) / 100;
    r.channelId = null;
    return null;
  }
  r.channelQtys = null;
  if (!r.channelId) { r.channelId = null; return null; }
  var ch = getById_(SHEETS.CHANNELS, r.channelId);
  if (!ch || ch.active === false) return 'invalid_channel';
  var qty = Number(r.qty || 0), pid = r.productId;
  if (qty > 0 && pid) {
    var fee = Number((ch.deliveryFees || {})[pid] || 0), com = ovClean && hasOwn_(ovClean, r.channelId) ? ovClean[r.channelId] : Number((ch.commissions || {})[pid] || 0);
    r.channelDeliveryFee = Math.round(qty * fee * 100) / 100;
    r.channelCommission = Math.round(qty * com * 100) / 100;
  }
  return null;
}

// A credit customer's units are part of the day's product lines (the cash
// figure holds them, and the credit comes off it), so on a day typed by
// product the credit may not name more of an item than the lines sold of it,
// nor an item no line sold: those units would leave no trace in the stock.
// A day typed as amounts only (no quantity anywhere) is not checked here; its
// sales show in the stock as sales without a quantity. (2026-10-05)
function creditOverLines_(rows, wholeBranch) {
  var lines = Object.create(null), credit = Object.create(null), byProduct = Object.create(null);
  rows.forEach(function (r) {
    r = r || {};
    // a branch day (2027): the credit is the branch's, over the lines of its store and all its cars
    var g = wholeBranch === true ? 'branch|day|' + r.date : r.sourceType + '|' + r.sourceId + '|' + r.date;
    if (r.productId && Number(r.qty) > 0) {
      byProduct[g] = true;
      lines[g + '|' + r.productId] = (lines[g + '|' + r.productId] || 0) + Number(r.qty);
    }
    if (Array.isArray(r.creditItems)) r.creditItems.forEach(function (it) {
      if (it && it.productId && Number(it.qty) > 0) credit[g + '|' + it.productId] = (credit[g + '|' + it.productId] || 0) + Number(it.qty);
    });
  });
  return Object.keys(credit).some(function (k) {
    var g = k.split('|').slice(0, 3).join('|');
    return (wholeBranch === true || byProduct[g]) && credit[k] > (lines[k] || 0) + 1e-9;
  });
}

// A discount on a product line (2026-10-07): the sale stays at its full price and
// the discount comes off the cash, like credit; on a card line the card amount is
// paid by card (discountOnCard), so the cash is untouched. Sales are always at full price. A reason from the list.
// why a receipt differs from what was declared (2026-12-06); 'other' needs a note
var DIFF_REASONS_ = ['count_error', 'missing_cash', 'fake_note', 'extra_cash', 'other'];
// a handover as its receiver sees it while blind counting is on: no amount, no statement
function blindCopy_(h) {
  var o = {}; safeOwnKeys_(h).forEach(function (k) { o[k] = h[k]; });
  o.amount = null; o.breakdown = null; o.originalAmount = null; o.blind = true; if (o.units) o.units = null;
  if (Array.isArray(o.perLocation)) o.perLocation = o.perLocation.map(function (p) { return { locationId: p.locationId }; });
  if (Array.isArray(o.perCluster)) o.perCluster = o.perCluster.map(function (p) { return { clusterId: p.clusterId }; });
  return o;
}
function blindFor_(h, user) { return blindReceipt_() && h && h.status === 'pending' && h.kind !== 'deposit' && h.toUserId === user.id ? blindCopy_(h) : h; }
var DISCOUNT_REASONS_ = ['loyal_customer', 'promotion', 'damaged_cylinder', 'price_match', 'manager_approved', 'other'];
function discountLimit_() { var v = Number(config_().discountLimit || 0); return isFinite(v) && v > 0 ? v : 0; }
function checkNonSalesFields_(r, siblingCash) {
  var MONEY_KEYS_ = ['cashSales', 'posSales', 'creditSales', 'deliveryFeeBankAmount', 'otherCash', 'expenseAmount',
    'directDepositAmount', 'discountAmount', 'bankTransferAmount', 'qty', 'unitPrice', 'cylindersOut', 'cylindersIn'];
  for (var mk = 0; mk < MONEY_KEYS_.length; mk++) {
    var mv = r[MONEY_KEYS_[mk]];
    if (mv == null || mv === '') continue;
    var mn = Number(mv);
    if (!isFinite(mn) || mn < 0 || mn > 1e8) return 'invalid_amount';
  }
  // the item the line sold, when it names one: a real, active product (security
  // review 2026-10-04: "__proto__" as an item broke the stock report for good)
  if (r.productId != null && r.productId !== '') {
    var lineProduct = typeof r.productId === 'string' ? getById_(SHEETS.PRODUCTS, r.productId) : null;
    if (!lineProduct || lineProduct.active === false) return 'invalid_product';
  }
  var creditErr = settleCredit_(r) || settleChannel_(r);
  if (creditErr) return creditErr;
  var disc = Number(r.discountAmount || 0);
  if (!isFinite(disc) || disc < 0) return 'invalid_amount';
  if (disc > 0) {
    if (DISCOUNT_REASONS_.indexOf(String(r.discountReason || '')) < 0) return 'discount_reason_required';
    // a card line is recorded at its full price like a cash one; its discount never touches the cash
    // a cash discount may sit on its own line of the day (the discounts section, 2026-10-07):
    // it is never more than the cash this row and the day's other rows leave in hand
    // this row's own cash in hand counts after its own deductions (credit, transfers, expenses,
    // delivery), like the deposit check below; review 2026-10-07: credit 300 of 300 + discount 50
    var dvat = vatRateOn_(r.date), ddl = Number(r.deliveryFeeBankAmount || 0);
    var rowHand = Number(r.cashSales || 0) - Number(r.creditSales || 0) - Number(r.creditCommission || 0) + Number(r.channelDeliveryFee || 0) - Number(r.channelCommission || 0)
      - Number(r.bankTransferAmount || 0) + Number(r.otherCash || 0) - Number(r.expenseAmount || 0) - ddl + (ddl > 0 ? (ddl / (1 + dvat)) * dvat : 0);
    if (r.discountOnCard === true ? !(Number(r.posSales || 0) > 0) || disc > Number(r.posSales || 0) + 0.005 : disc > rowHand + Math.max(0, Number(siblingCash || 0)) + 0.005) return 'discount_over_sale';
  }
  var other = Number(r.otherCash || 0);
  if (other < 0 || Number(r.expenseAmount || 0) < 0 || Number(r.directDepositAmount || 0) < 0) return 'invalid_amount';
  // a customer's transfer straight into the company account: in the sales
  // figure, but never cash in hand
  var transfer = Number(r.bankTransferAmount || 0);
  if (!isFinite(transfer) || transfer < 0) return 'invalid_amount';
  // whose customers it came from (2026-10-26): a sales channel's (Souq Gas) or regular ones
  if (transfer > 0 && r.bankTransferKind != null && r.bankTransferKind !== '') {
    if (r.bankTransferKind === 'channel') {
      var tch = typeof r.bankTransferChannelId === 'string' ? getById_(SHEETS.CHANNELS, r.bankTransferChannelId) : null;
      if (!tch) return 'invalid_transfer_kind';
    } else if (r.bankTransferKind !== 'normal') return 'invalid_transfer_kind';
  }
  if (other > 0) {
    var inc = r.otherCashItemId ? getById_(SHEETS.INCOME_ITEMS, r.otherCashItemId) : null;
    if (!inc || inc.active === false) return 'invalid_income_item';
    if (!String(r.otherCashReason || '').trim()) return 'reason_required';
    // cash a credit customer paid at the branch names him, so his statement shows it (2026-10-06)
    if (r.paymentCustomerId && inc.system !== 'customer_payment') r.paymentCustomerId = null;
    if (r.paymentCustomerId) {
      var payer = typeof r.paymentCustomerId === 'string' ? getById_(SHEETS.CUSTOMERS, r.paymentCustomerId) : null;
      if (!payer) return 'unknown_customer';
      if (payer.active === false) return 'invalid_customer';
    } else if (inc.system === 'customer_payment') return 'customer_required';
  }
  var exp = Number(r.expenseAmount || 0);
  if (exp > 0) {
    var ex = r.expenseItemId ? getById_(SHEETS.EXPENSE_ITEMS, r.expenseItemId) : null;
    if (!ex || ex.active === false) return 'invalid_expense_item';
    if (!String(r.expenseReason || '').trim()) return 'reason_required';
  }
  // A credit sale is money the branch is owed; without a name on it nobody
  // can chase it.
  // A negative figure would quietly take cash off what is owed.
  var nums = [r.cashSales, r.posSales, r.creditSales, r.deliveryFeeBankAmount, r.qty, r.unitPrice, r.cylindersOut, r.cylindersIn];
  for (var ni = 0; ni < nums.length; ni++) {
    if (nums[ni] == null || nums[ni] === '') continue;
    var nv = Number(nums[ni]);
    if (!isFinite(nv) || nv < 0 || nv > 1e8) return 'invalid_amount';
  }
  var dep = Number(r.directDepositAmount || 0);
  if (dep > 0) {
    if (!String(r.directDepositRef || '').trim()) return 'deposit_needs_reference';
    // You can only bank cash you actually hold: everything this entry adds
    // to the hand, minus what it already takes out.
    var vat = vatRateOn_(r.date);
    var delivery = Number(r.deliveryFeeBankAmount || 0);
    // `siblingCash` is the cash on the OTHER rows of the same submission for
    // the same source and date: one real day gets split across several rows
    // in product mode, and the deposit rides on the first of them.
    var inHand = Number(r.cashSales || 0) - Number(r.creditSales || 0) - Number(r.creditCommission || 0) + Number(r.channelDeliveryFee || 0) - Number(r.channelCommission || 0) - transfer + Number(siblingCash || 0) + other
      - delivery + (delivery > 0 ? (delivery / (1 + vat)) * vat : 0) - exp - (r.discountOnCard === true ? 0 : disc);
    if (dep > inHand + 0.005) return 'deposit_exceeds_cash';
  }
  return null;
}

// Cash the other rows of this submission leave in hand, for the same source
// and date: what they bring in, less what they take out, including the
// الموازنات they bank themselves (so two lines cannot bank the same cash).
function siblingCash_(rows, index, wholeBranch) {
  var me = rows[index] || {};
  var sum = 0;
  var vat = vatRateOn_(me.date);
  for (var i = 0; i < rows.length; i++) {
    if (i === index) continue;
    var o = rows[i] || {};
    if ((wholeBranch === true || (o.sourceType === me.sourceType && o.sourceId === me.sourceId)) && o.date === me.date) {
      var dl = Number(o.deliveryFeeBankAmount || 0);
      sum += Number(o.cashSales || 0) - Number(o.creditSales || 0) - Number(o.creditCommission || 0) + Number(o.channelDeliveryFee || 0) - Number(o.channelCommission || 0) - Number(o.bankTransferAmount || 0)
        + Number(o.otherCash || 0) - Number(o.expenseAmount || 0) - dl + (dl > 0 ? (dl / (1 + vat)) * vat : 0)
        - Number(o.directDepositAmount || 0) - (o.discountOnCard === true ? 0 : Number(o.discountAmount || 0));
    }
  }
  return sum;
}

// A الموازنة names the branch's POS device (when it has one) and carries a
// photo its author uploaded. Checked where the branch is known. An admin's
// file import may carry neither: those rows come from paper, after the fact.
function checkDepositSlip_(r, user, locationId, freed) {
  if (!(Number(r.directDepositAmount || 0) > 0)) return null;
  // a day entered for one POS machine banks its الموازنة on that machine
  // (2026-09-29): no device named means that one, another one is refused
  if (r.sourceType === 'pos' && r.sourceId) {
    if (!r.directDepositPosId) r.directDepositPosId = r.sourceId;
    else if (r.directDepositPosId !== r.sourceId) return 'deposit_pos_mismatch';
  }
  if (user.role === 'admin' && !r.directDepositPhotoId) return null;
  if (!r.directDepositPhotoId) return 'deposit_needs_photo';
  var ph = getById_(SHEETS.ENTRY_PHOTOS, r.directDepositPhotoId);
  // `freed`: entries this same request cancels and replaces, whose slip is free again
  if (!ph || ph.uploadedBy !== user.id || (ph.usedBy && !(freed && freed[ph.usedBy]))) return 'invalid_photo';
  var devices = readSheet(SHEETS.POS).filter(function (m) {
    return m.active !== false && resolveSourceLocation_('pos', m.id, r.date) === locationId;
  });
  // A day entered for the branch itself (2026-10-01) may bank one الموازنة for
  // all its devices together: no device named means the branch as a whole. A
  // car's day still says which device.
  if (r.directDepositPosId) {
    if (!devices.some(function (m) { return m.id === r.directDepositPosId; })) return 'invalid_pos';
  } else if (devices.length && r.sourceType !== 'store') return 'deposit_needs_pos';
  return null;
}
// The bank receipt of a customer's transfer (the owner, 2026-12-27): each transfer on the branch day carries its
// own, uploaded by the person saving, used by nothing else. What the app read on it is kept beside it.
function checkTransferSlip_(r, i, rows, user, freed) {
  if (!(Number(r.bankTransferAmount || 0) > 0)) return null;
  var id = r.bankTransferPhotoId;
  if (!id || typeof id !== 'string') return 'transfer_needs_photo';
  var ph = getById_(SHEETS.ENTRY_PHOTOS, id);
  if (!ph || ph.uploadedBy !== user.id || (ph.usedBy && !(freed && freed[ph.usedBy]))) return 'invalid_photo';
  if (rows.some(function (o, j) { return o && ((j !== i && Number(o.bankTransferAmount || 0) > 0 && o.bankTransferPhotoId === id) || (Number(o.directDepositAmount || 0) > 0 && o.directDepositPhotoId === id)); })) return 'transfer_photo_twice';
  return null;
}
function freePhotos_(e) {
  [e.directDepositPhotoId, e.bankTransferPhotoId].forEach(function (id) {
    var ph = id ? getById_(SHEETS.ENTRY_PHOTOS, id) : null;
    if (ph && ph.usedBy === e.id) { ph.usedBy = null; writeRow(SHEETS.ENTRY_PHOTOS, ph); }
  });
}
function claimPhoto_(photoId, entryId) {
  if (!photoId) return;
  var ph = getById_(SHEETS.ENTRY_PHOTOS, photoId);
  if (!ph) return;
  ph.usedBy = entryId;
  writeRow(SHEETS.ENTRY_PHOTOS, ph);
}
// The photo goes up before the entry, so the entry request stays small.
// The collector uploads his bank slip the same way before recordDeposit (2026-10-17).
var ENTRY_PHOTO_ROLES_ = ['admin', 'store_manager', 'driver', 'cluster_manager', 'branch_worker', 'collector'];
function actionUploadEntryPhoto_(req, user) {
  if (ENTRY_PHOTO_ROLES_.indexOf(user.role) < 0) return { ok: false, error: 'forbidden' };
  var b64 = String(req.fileBase64 || '');
  if (!b64 || b64.length > 8000000) return { ok: false, error: 'invalid_input' };
  var fileId = saveDepositSlip_(b64, req.fileName, req.fileMime);
  writeRow(SHEETS.ENTRY_PHOTOS, { id: fileId, uploadedBy: user.id, createdAt: new Date().toISOString(), usedBy: null });
  return { ok: true, fileId: fileId };
}

// The non-sales columns every entry row carries, whichever path created it.
function nonSalesFields_(r) {
  return {
    discountAmount: Number(r.discountAmount || 0) > 0 ? Math.round(Number(r.discountAmount) * 100) / 100 : 0,
    discountReason: Number(r.discountAmount || 0) > 0 ? String(r.discountReason || '') : '',
    discountOnCard: Number(r.discountAmount || 0) > 0 && r.discountOnCard === true,
    // over the limit in Settings: flagged for Finance, never blocked
    discountFlag: discountLimit_() > 0 && Number(r.discountAmount || 0) > discountLimit_(),
    // what the discount was for, in the author's words (the discounts section, 2026-10-07)
    discountNote: Number(r.discountAmount || 0) > 0 ? String(r.discountNote || '').trim().slice(0, 1000) : '',
    otherCash: Number(r.otherCash || 0),
    otherCashItemId: Number(r.otherCash || 0) > 0 ? r.otherCashItemId : null,
    otherCashReason: Number(r.otherCash || 0) > 0 ? String(r.otherCashReason || '').trim().slice(0, 1000) : '',
    paymentCustomerId: Number(r.otherCash || 0) > 0 ? (r.paymentCustomerId || null) : null,
    expenseAmount: Number(r.expenseAmount || 0),
    expenseItemId: Number(r.expenseAmount || 0) > 0 ? r.expenseItemId : null,
    expenseReason: Number(r.expenseAmount || 0) > 0 ? String(r.expenseReason || '').trim().slice(0, 1000) : '',
    directDepositAmount: Number(r.directDepositAmount || 0),
    directDepositRef: Number(r.directDepositAmount || 0) > 0 ? String(r.directDepositRef || '').trim() : '',
    // What the deposit was for, in the depositor's own words. The company
    // calls these deposits "الموازنات", which is what the form suggests.
    directDepositNote: Number(r.directDepositAmount || 0) > 0 ? String(r.directDepositNote || '').trim().slice(0, 1000) : '',
    directDepositPosId: Number(r.directDepositAmount || 0) > 0 ? (r.directDepositPosId || null) : null,
    directDepositPhotoId: Number(r.directDepositAmount || 0) > 0 ? (r.directDepositPhotoId || null) : null,
    bankTransferAmount: Number(r.bankTransferAmount || 0),
    bankTransferKind: Number(r.bankTransferAmount || 0) > 0 && (r.bankTransferKind === 'normal' || r.bankTransferKind === 'channel') ? r.bankTransferKind : null,
    bankTransferChannelId: Number(r.bankTransferAmount || 0) > 0 && r.bankTransferKind === 'channel' ? (r.bankTransferChannelId || null) : null,
    bankTransferPhotoId: Number(r.bankTransferAmount || 0) > 0 && typeof r.bankTransferPhotoId === 'string' ? (r.bankTransferPhotoId || null) : null,
    bankTransferRef: Number(r.bankTransferAmount || 0) > 0 ? String(r.bankTransferRef || '').trim().slice(0, 100) : '',
    bankTransferCheck: Number(r.bankTransferAmount || 0) > 0 && r.bankTransferPhotoId ? depReceiptCheck_(r.bankTransferCheck) || null : null,
    // what a delivery-fee line was for, and who owes a credit sale
    deliveryNote: Number(r.deliveryFeeBankAmount || 0) > 0 ? String(r.deliveryNote || '').trim().slice(0, 1000) : '',
    creditCustomer: Number(r.creditSales || 0) > 0 ? String(r.creditCustomer || '').trim() : '',
    creditCustomerId: Number(r.creditSales || 0) > 0 ? (r.creditCustomerId || null) : null,
    creditItems: Number(r.creditSales || 0) > 0 && r.creditItems && r.creditItems.length ? r.creditItems : null,
    creditDeliveryFee: Number(r.creditSales || 0) > 0 ? Number(r.creditDeliveryFee || 0) : 0,
    creditCommission: Number(r.creditSales || 0) > 0 ? Number(r.creditCommission || 0) : 0,
    channelId: r.channelId || null,
    channelQtys: r.channelQtys || null,
    channelDeliveryFee: Number(r.channelDeliveryFee || 0),
    channelCommission: Number(r.channelCommission || 0),
    channelComRates: r.channelComRates || null,
    // the rules the day was worked out by (2026-10-04): a later change never rewrites it
    creditFeeRule: 2,
    // whether the day's prices were typed with VAT (2026-10-06): its invoice and statement read it
    salesIncludeVat: salesIncludeVat_(),
    // the rate in force on the day's own date: a past day entered late keeps it
    vatRate: vatRateOn_(r.date)
  };
}

// Cash banked at the source is still a deposit: it is written as the same
// kind:'deposit' row the collector's deposit creates, so bank reconciliation,
// the 'deposited' totals and the deposit document all pick it up with no
// special cases — only `direct:true` and sourceEntryIds tell them apart.
function recordDirectDeposit_(entry, user) {
  var deposit = {
    id: Utilities.getUuid(),
    kind: 'deposit',
    direct: true,
    fromUserId: user.id,
    toUserId: null,
    locationId: entry.locationId,
    amount: Number(entry.directDepositAmount || 0),
    breakdown: { storeCash: 0, carCash: 0, posCash: 0, deliveryFee: 0, posSales: 0, creditSales: 0, vatOnDelivery: 0,
      otherCash: 0, expenses: 0, directDeposit: 0, netCashOwed: Number(entry.directDepositAmount || 0) },
    bankReference: entry.directDepositRef || '',
    note: entry.directDepositNote || '',
    attachmentId: entry.directDepositPhotoId || null,
    posId: entry.directDepositPosId || null,
    sourceEntryIds: [entry.id],
    sourceHandoffIds: [],
    handoffDate: String(entry.date || '').slice(0, 10) || undefined,
    entryDate: String(entry.date || '').slice(0, 10) || undefined,
    consumedBy: null,
    status: 'completed',
    createdAt: new Date().toISOString(),
    confirmedAt: new Date().toISOString(),
    confirmedBy: user.id
  };
  writeRow(SHEETS.HANDOFFS, deposit);
  logAudit_('direct_deposit', user.id, deposit.id);
  return deposit;
}

// The company's calendar day, in Riyadh.
function todayRiyadh_() {
  return Utilities.formatDate(new Date(), 'Asia/Riyadh', 'yyyy-MM-dd');
}

// A day a source has already handed over is closed: nothing more may be
// added to it, because anything added there (an expense, a credit sale, a
// الموازنة) would quietly change figures the next level has accepted. Today
// stays open, so a second handover in the same day still works. Future dates
// are never accepted.
function entryDateError_(sourceType, sourceId, date) {
  // a real calendar day from 2020 on (security review 2026-11-30): 2026-02-31 or 2026-11-00 passed the
  // pattern before, and a day that does not exist also slipped past the closed-day check below
  if (!invDateOk_(String(date || ''))) return 'invalid_date';
  var today = todayRiyadh_();
  if (date > today) return 'future_date';
  if (date < today) {
    var handed = readSheet(SHEETS.ENTRIES).some(function (e) {
      return e.sourceType === sourceType && e.sourceId === sourceId && e.date === date && e.consumedBy && !e.voided;
    });
    if (handed) return 'day_closed';
  }
  return null;
}

// Cancelling an entry: only its own author, only before it has been handed
// over, always with a reason, and never by deleting the row. A cancelled
// entry stays on file (voided) and drops out of every total. Several ids go
// together (one submission's rows) and all-or-nothing.
function actionVoidEntries_(req, user) {
  var ids = Array.isArray(req.ids) ? req.ids : (req.id ? [req.id] : []);
  var reason = String(req.reason || '').trim();
  if (!ids.length) return { ok: false, error: 'invalid_input' };
  if (!reason) return { ok: false, error: 'reason_required' };
  var plan = voidPlan_(ids, user);
  if (!plan.ok) return plan;
  voidApply_(plan, user, reason);
  return { ok: true, voided: plan.rows.length, depositsVoided: plan.deposits.length };
}
// what cancelling these entries would touch, or why it may not: reads only
function voidPlan_(ids, user) {
  var rows = [], deposits = [];
  for (var i = 0; i < ids.length; i++) {
    var e = getById_(SHEETS.ENTRIES, ids[i]);
    if (!e) return { ok: false, error: 'not_found' };
    if (e.voided) return { ok: false, error: 'already_voided' };
    // not even an admin: the person who wrote it is the only one who may
    // take it back, so nobody else can make someone's figure disappear
    if (e.enteredBy !== user.id) return { ok: false, error: 'not_your_entry' };
    if (e.consumedBy) return { ok: false, error: 'entry_locked' };
    if (user.role === 'cluster_manager' && activeAreaOf_(user.id)) { var vl = getById_(SHEETS.LOCATIONS, e.locationId); if (!vl || vl.clusterId !== activeAreaOf_(user.id)) return { ok: false, error: 'other_area' }; }
    // a credit sale on an issued tax invoice: a credit note first (2026-10-06)
    if (e.creditCustomerId && invoicedEntries_()[e.id]) return { ok: false, error: 'entry_invoiced' };
    // Its الموازنة goes with it — unless Finance has already matched that
    // deposit to the bank statement: then the bank has confirmed the money
    // moved, and the day stays as it is.
    var dep = directDepositOf_(e.id);
    if (dep && (dep.reconciled || dep.wasReconciled)) return { ok: false, error: 'deposit_reconciled' };
    if (dep) deposits.push(dep);
    rows.push(e);
  }
  return { ok: true, rows: rows, deposits: deposits };
}
function voidApply_(plan, user, reason) {
  var rows = plan.rows, deposits = plan.deposits, at = new Date().toISOString();
  rows.forEach(function (e) {
    e.voided = true; e.voidedAt = at; e.voidedBy = user.id; e.voidReason = reason;
    writeRow(SHEETS.ENTRIES, e);
    logAudit_('void_entry', user.id, e.id);
    // its slip photo is free again, so the corrected day can carry the same slip (2026-10-06)
    freePhotos_(e);
  });
  missingTouch_(rows);
  deposits.forEach(function (d) {
    d.status = 'voided'; d.voidedAt = at; d.voidedBy = user.id; d.voidReason = reason;
    writeRow(SHEETS.HANDOFFS, d);
    logAudit_('void_direct_deposit', user.id, d.id);
  });
}

// ---------- The admin cancels a whole transaction (2026-10-12, duplicates found) ----------
// Every line saved under the same number, whoever entered it, with its own bank
// deposit (الموازنة). Nothing is deleted: rows are marked cancelled with the
// reason, drop out of every total and stay in the audit trail. A day already in a
// handover that nobody has received yet (pending, with the deputy, or disputed)
// takes that handover back with it: the handover is cancelled and its other days
// return to their sender to be sent again. A handover already received, a sale on
// a tax invoice, or a deposit matched to the bank statement stop it.
function actionAdminVoidTransaction_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var ids = Array.isArray(req.ids) ? req.ids : (req.id ? [req.id] : []);
  var reason = String(req.reason || '').trim().slice(0, 1000);
  if (!ids.length) return { ok: false, error: 'invalid_input' };
  if (!reason) return { ok: false, error: 'reason_required' };
  var all = readSheet(SHEETS.ENTRIES), pick = {};
  ids.forEach(function (id) {
    var e = all.filter(function (x) { return x.id === id; })[0];
    if (!e) return;
    all.forEach(function (x) { if (x.id === e.id || (e.txNo && x.txNo === e.txNo) || (e.submissionId && x.submissionId === e.submissionId)) pick[x.id] = x; });
  });
  var rows = Object.keys(pick).map(function (k) { return pick[k]; }).filter(function (e) { return !e.voided; });
  if (!rows.length) return { ok: false, error: 'not_found' };
  var inv = invoicedEntries_(), handoffs = {}, deposits = [];
  for (var i = 0; i < rows.length; i++) {
    var e = rows[i];
    if (e.creditCustomerId && inv[e.id]) return { ok: false, error: 'entry_invoiced' };
    var dep = directDepositOf_(e.id);
    if (dep && (dep.reconciled || dep.wasReconciled)) return { ok: false, error: 'deposit_reconciled' };
    if (dep) deposits.push(dep);
    if (e.consumedBy) {
      var h = getById_(SHEETS.HANDOFFS, e.consumedBy);
      // inside an area batch, or a handover already received or passed on: not here
      if (!h || h.consumedBy || ['pending', 'pending_deputy', 'disputed'].indexOf(h.status) < 0) {
        return { ok: false, error: 'entry_handed_on', existingTxNo: h ? (h.txNo || '') : '' };
      }
      // an admin who is a party to it, or who raised its dispute, does not cancel it
      if (h.fromUserId === user.id || h.toUserId === user.id || h.createdBy === user.id || h.disputedBy === user.id) return { ok: false, error: 'conflict_of_interest' };
      handoffs[h.id] = h;
    }
  }
  var at = new Date().toISOString(), hList = Object.keys(handoffs).map(function (k) { return handoffs[k]; });
  hList.forEach(function (h) {
    releaseConsumed_(h);
    h.status = 'voided'; h.voidedAt = at; h.voidedBy = user.id; h.voidReason = reason;
    writeRow(SHEETS.HANDOFFS, h);
    logAudit_('admin_void_handoff', user.id, h.id);
  });
  rows.forEach(function (e) {
    var fresh = getById_(SHEETS.ENTRIES, e.id) || e;
    fresh.voided = true; fresh.voidedAt = at; fresh.voidedBy = user.id; fresh.voidReason = reason; fresh.consumedBy = null;
    writeRow(SHEETS.ENTRIES, fresh);
    logAudit_('admin_void_entry', user.id, fresh.id);
    freePhotos_(fresh);
  });
  missingTouch_(rows);
  deposits.forEach(function (d) {
    d.status = 'voided'; d.voidedAt = at; d.voidedBy = user.id; d.voidReason = reason;
    writeRow(SHEETS.HANDOFFS, d);
    logAudit_('void_direct_deposit', user.id, d.id);
  });
  return { ok: true, voided: rows.length, handoffsVoided: hList.length, depositsVoided: deposits.length };
}

// The owner (2026-11-05, DAY-2026-000267): "cancel all and remove it from the bank". An admin
// cancels a day even after its cash was received and banked: the day, every handover that carried
// only this day, and its part of the bank deposit (the deposit's amount, breakdown and areas are
// worked out again from what is left, each change kept in `adjustments`). Refused when a handover
// on the way also carries other cash (it cannot be split), when the deposit was matched with the
// bank statement, when credit was invoiced, and without the word CANCEL. Nothing is deleted.
function actionAdminCancelBanked_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var reason = String(req.reason || '').trim().slice(0, 1000);
  if (!reason) return { ok: false, error: 'reason_required' };
  if (String(req.confirm || '') !== 'CANCEL') return { ok: false, error: 'cancel_confirm_required' };
  var all = readSheet(SHEETS.ENTRIES), pick = Object.create(null);
  var e0 = all.filter(function (x) { return x.id === String(req.id || ''); })[0];
  if (!e0) return { ok: false, error: 'not_found' };
  all.forEach(function (x) { if (!x.voided && (x.id === e0.id || (e0.txNo && x.txNo === e0.txNo) || (e0.submissionId && x.submissionId === e0.submissionId))) pick[x.id] = x; });
  var rows = Object.keys(pick).map(function (k) { return pick[k]; });
  if (!rows.length) return { ok: false, error: 'not_found' };
  var inv = invoicedEntries_(), directs = [];
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].creditCustomerId && inv[rows[i].id]) return { ok: false, error: 'entry_invoiced' };
    var dd = directDepositOf_(rows[i].id);
    if (dd && (dd.reconciled || dd.wasReconciled)) return { ok: false, error: 'deposit_reconciled' };
    if (dd) directs.push(dd);
  }
  // the way up: every handover must hold only this day (and the handovers below it on this way)
  var hs = readSheet(SHEETS.HANDOFFS), hById = Object.create(null); hs.forEach(function (h) { hById[h.id] = h; });
  var chain = [], cur = null, seen = Object.create(null);
  var top = rows[0].consumedBy || null;
  for (var j = 0; j < rows.length; j++) if ((rows[j].consumedBy || null) !== top) return { ok: false, error: 'handoff_shared' };
  var deposit = null;
  // inside an area batch (no handover row yet): that is the batch's to reject, not this
  if (top && !hById[top]) return { ok: false, error: 'entry_handed_on' };
  cur = top ? hById[top] : null;
  while (cur && !seen[cur.id]) {
    seen[cur.id] = 1;
    if (cur.kind === 'deposit') { deposit = cur; break; }
    if (['voided', 'returned', 'rejected'].indexOf(cur.status) >= 0) return { ok: false, error: 'not_found' };
    var below = chain.length ? [chain[chain.length - 1].id] : [];
    var srcE = (cur.sourceEntryIds || []).filter(function (id) { var e = all.filter(function (x) { return x.id === id; })[0]; return !(e && e.voided); });
    var srcH = (cur.sourceHandoffIds || []).filter(function (id) { var h = hById[id]; return h && ['voided', 'returned', 'rejected'].indexOf(h.status) < 0; });
    var onlyE = srcE.every(function (id) { return pick[id]; }), onlyH = srcH.every(function (id) { return below.indexOf(id) >= 0; });
    if (!onlyE || !onlyH || (chain.length === 0 && srcH.length) || (chain.length && srcE.length)) return { ok: false, error: 'handoff_shared', existingTxNo: cur.txNo || '' };
    chain.push(cur);
    cur = cur.consumedBy ? hById[cur.consumedBy] : null;
  }
  if (deposit && (deposit.reconciled || deposit.wasReconciled)) return { ok: false, error: 'deposit_reconciled', existingTxNo: deposit.txNo || '' };
  if (deposit && deposit.status !== 'completed') return { ok: false, error: 'not_found' };
  // nobody cuts a chain their own cash went through (CLAUDE.md trap 3)
  var parties = chain.concat(deposit ? [deposit] : []).concat(directs);
  if (parties.some(function (h) { return [h.fromUserId, h.toUserId, h.createdBy, h.confirmedBy, h.disputedBy].indexOf(user.id) >= 0; })) return { ok: false, error: 'conflict_of_interest' };
  var at = new Date().toISOString(), adj = null;
  if (deposit) {
    var last = chain[chain.length - 1];
    var keep = (deposit.sourceHandoffIds || []).filter(function (id) { return id !== last.id; }).map(function (id) { return hById[id]; }).filter(Boolean);
    // the deposit's own banked figure less exactly what this day's handover carried: money it holds
    // beyond its requests (overBanked, a request corrected out) stays where it is
    var before = Number(deposit.amount || 0), took = Math.round(Number(last.amount || 0) * 100) / 100, after = Math.round((before - took) * 100) / 100;
    adj = { at: at, by: user.id, reason: reason, removedHandoffId: last.id, removedTxNo: last.txNo || '', removedAmount: took, amountBefore: before, amountAfter: after };
    deposit.adjustments = (deposit.adjustments || []).concat([adj]);
    deposit.sourceHandoffIds = keep.map(function (h) { return h.id; });
    if (!(deposit.sourceHandoffIds || []).length && !(after > 0.004)) { deposit.status = 'voided'; deposit.voidedAt = at; deposit.voidedBy = user.id; deposit.voidReason = reason; }
    else {
      if (deposit.originalBankAmount == null) deposit.originalBankAmount = before;
      deposit.amount = after;
      deposit.breakdown = sumBreakdowns_(keep.map(function (h) { return h.breakdown; }));
      deposit.perCluster = collectorPerCluster_(keep);
      // the deposit's day follows what it still holds (unless it was set by hand)
      if (!deposit.dateChanged) { var dc = hoDateCtx_(); dc.hById[last.id] = Object.assign({}, last, { status: 'voided' }); rows.forEach(function (e) { dc.eById[e.id] = Object.assign({}, e, { voided: true }); }); dc.memo = Object.create(null); hoStampDate_(dc, deposit, null, null, user); }
    }
    writeRow(SHEETS.HANDOFFS, deposit);
    logAudit_('admin_deposit_reduced', user.id, deposit.id + ' ' + before + ' -> ' + after + ' (' + (last.txNo || last.id) + '): ' + reason);
  }
  chain.forEach(function (h) {
    h.status = 'voided'; h.voidedAt = at; h.voidedBy = user.id; h.voidReason = reason; h.consumedBy = null; h.cancelledAfterBanking = !!deposit;
    writeRow(SHEETS.HANDOFFS, h);
    logAudit_('admin_void_handoff', user.id, h.id);
  });
  rows.forEach(function (e) {
    var fresh = getById_(SHEETS.ENTRIES, e.id) || e;
    fresh.voided = true; fresh.voidedAt = at; fresh.voidedBy = user.id; fresh.voidReason = reason; fresh.consumedBy = null;
    writeRow(SHEETS.ENTRIES, fresh);
    logAudit_('admin_void_entry', user.id, fresh.id);
    freePhotos_(fresh);
  });
  missingTouch_(rows);
  directs.forEach(function (d) {
    d.status = 'voided'; d.voidedAt = at; d.voidedBy = user.id; d.voidReason = reason;
    writeRow(SHEETS.HANDOFFS, d);
    logAudit_('void_direct_deposit', user.id, d.id);
  });
  return { ok: true, voided: rows.length, handoffsVoided: chain.length, deposit: deposit ? { id: deposit.id, txNo: deposit.txNo || '', status: deposit.status, amountBefore: adj.amountBefore, amountAfter: adj.amountAfter } : null };
}

// The bank deposit a day's الموازنة wrote, if it is still standing.
function directDepositOf_(entryId) {
  return readSheet(SHEETS.HANDOFFS).filter(function (h) {
    return h.kind === 'deposit' && h.direct && h.status !== 'voided' && (h.sourceEntryIds || []).indexOf(entryId) >= 0;
  })[0] || null;
}

// ---------- No day entered twice (2026-10-12, the user found a branch's day saved twice by one person) ----------
// A form sent again (a second tap, a retry after a lost answer) carries the same
// submissionId: it is saved once and the repeat answers 'already saved'. A new form
// for a source and date that already has sales on file is refused with that entry's
// number, open or handed over (since 2026-10-21: DAY-2026-000237 was a day saved twice):
// correct or cancel the open one, or ask an admin to cancel a duplicate. Both actions run under the script lock, so two taps cannot both pass.
function savedSubmission_(submissionId) {
  if (!submissionId) return [];
  var id = String(submissionId).slice(0, 64);
  return readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === id && !e.voided; });
}
// a day's sales: what makes a second entry of the same day a duplicate. A later
// line without sales (a customer's payment, a collection) is not one.
function entryHasSales_(e) {
  return Number(e.cashSales || 0) > 0 || Number(e.posSales || 0) > 0 || Number(e.creditSales || 0) > 0 || Number(e.qty || 0) > 0;
}
function openDayEntry_(sourceType, sourceId, date, submissionId, row) {
  var sid = submissionId ? String(submissionId).slice(0, 64) : null, rows = readSheet(SHEETS.ENTRIES);
  for (var i = 0; i < rows.length; i++) {
    var e = rows[i];
    // open, or uploaded by the area manager (a batch entry is consumed by its batch)
    if (e.voided || e.sourceType !== sourceType || e.sourceId !== sourceId || e.date !== date || !entryHasSales_(e)) continue;
    // handed over: a second handover the same day goes through, but the same sales typed again do not
    // (2026-10-21: DAY-2026-000237 was a day saved twice, same product, quantity and amount)
    if (e.consumedBy && !e.batchId && !(row && sameSale_(e, row))) continue;
    if (sid && e.submissionId === sid) continue;
    return e;
  }
  return null;
}
function sameSale_(a, b) {
  function n(v) { return Math.round(Number(v || 0) * 100); }
  return n(a.cashSales) === n(b.cashSales) && n(a.posSales) === n(b.posSales) && (a.productId || null) === (b.productId || null) && n(a.qty) === n(b.qty);
}
// ---------- A day copied onto another date (2026-12-27, the owner: DAY-2026-002897) ----------
// The rule above looks at one date only. A day typed after midnight went in under the new date, then again
// under the right one: ten equal lines, two handovers, 47,030 asked for twice. So a source's sales are also
// held against its other days within COPY_DAYS_: three or more lines all equal is a copy, refused; the same
// total otherwise (a small branch can sell the same twice) is asked about, once (req.sameDayOk).
var COPY_DAYS_ = 3, NIGHT_UNTIL_ = 6;
function riyadhHour_() { return Number(Utilities.formatDate(new Date(), 'Asia/Riyadh', 'H')); }
function dayPrint_(rows) {
  function n(v) { return Math.round(Number(v || 0) * 100); }
  var s = rows.filter(entryHasSales_);
  return { n: s.length, total: s.reduce(function (a, e) { return a + n(e.cashSales) + n(e.posSales); }, 0),
    key: s.map(function (e) { return [e.productId || '', n(e.qty), n(e.cashSales), n(e.posSales), n(e.creditSales)].join(':'); }).sort().join('|') };
}
// rows: the request's own. others: days on file (or in the same request) to hold it against. skip(e): not one of them
function copiedDay_(rows, sourceType, sourceId, date, skip) {
  function own(e) { return e && e.sourceType === sourceType && e.sourceId === sourceId; }
  var me = dayPrint_(rows.filter(function (r) { return own(r) && r.date === date; }));
  if (!me.n || !me.total) return null;
  var at = Date.parse(date + 'T00:00:00Z'), days = Object.create(null), like = null;
  function near(d) { var g = Math.abs(Date.parse(d + 'T00:00:00Z') - at) / 864e5; return g > 0 && g <= COPY_DAYS_; }
  // one saved day is one form (submissionId) or one number, never the whole date: a day can hold two handovers
  readSheet(SHEETS.ENTRIES).forEach(function (e) {
    if (!own(e) || e.voided || !near(e.date) || (skip && skip(e))) return;
    var k = e.date + '|' + (e.submissionId || e.batchId || e.txNo || e.date); (days[k] = days[k] || []).push(e);
  });
  rows.forEach(function (r) { if (own(r) && r.date < date && near(r.date)) { var k = r.date + '|request'; (days[k] = days[k] || []).push(r); } });
  var keys = Object.keys(days);
  for (var i = 0; i < keys.length; i++) {
    var g = days[keys[i]], p = dayPrint_(g);
    if (p.total !== me.total) continue;
    var hit = { sure: me.n >= 3 && p.key === me.key, date: g[0].date, txNo: g[0].txNo || '', enteredBy: g[0].enteredBy || '' };
    if (hit.sure) return hit;
    like = like || hit;
  }
  return like;
}
// one form (one source and day) from a screen: what is refused, and what is asked once
function dayGuard_(req, rows, r) {
  if (!r.submissionId) return null;
  var sid = String(r.submissionId).slice(0, 64), c = copiedDay_(rows, r.sourceType, r.sourceId, r.date, function (e) { return e.submissionId === sid; });
  if (c && c.sure) return { ok: false, error: 'day_copied', existingTxNo: c.txNo, existingDate: c.date, enteredBy: c.enteredBy };
  var oneDay = rows.every(function (x) { return x && x.sourceType === r.sourceType && x.sourceId === r.sourceId && x.date === r.date; });
  if (!oneDay || !rows.some(entryHasSales_)) return null;
  if (r.date === todayRiyadh_() && riyadhHour_() < NIGHT_UNTIL_ && req.nightOk !== true) return { ok: false, error: 'night_date_confirm' };
  if (c && req.sameDayOk !== true) return { ok: false, error: 'day_same_total', existingTxNo: c.txNo, existingDate: c.date, enteredBy: c.enteredBy };
  return null;
}
function actionCreateEntry_(req, user) {
  if (!req.date || !req.sourceType || !req.sourceId) return { ok: false, error: 'source_required' };
  var scope = checkEntryScope_(user, req.sourceType, req.sourceId, req.date);
  if (!scope.ok) return { ok: false, error: scope.error };
  var again = savedSubmission_(req.submissionId).filter(function (e) { return e.enteredBy === user.id; });
  if (again.length) return { ok: true, already: true, entry: again[0] };
  var dateErr = entryDateError_(req.sourceType, req.sourceId, req.date);
  if (dateErr) return { ok: false, error: dateErr };

  if (Number(req.deliveryFeeBankAmount || 0) > 0 &&
    !deliveryNeedsSale_(req.sourceType, req.sourceId, req.date, req.cashSales, req.posSales, false, req.creditSales)) {
    return { ok: false, error: 'delivery_without_sale' };
  }
  if (creditOverLines_([req])) return { ok: false, error: 'credit_over_lines' };
  var nonSalesErr = checkNonSalesFields_(req) || checkDepositSlip_(req, user, scope.locationId);
  if (nonSalesErr) return { ok: false, error: nonSalesErr };
  // every screen sends a form number; a bare API call (the test harness) keeps the old behaviour
  var dup = req.submissionId && entryHasSales_(req) ? openDayEntry_(req.sourceType, req.sourceId, req.date, req.submissionId, req) : null;
  if (dup) return { ok: false, error: 'day_already_entered', existingTxNo: dup.txNo || '', existingId: dup.id, enteredBy: dup.enteredBy };
  var bdErr = branchDayGuard_(user, req, scope.locationId);
  if (bdErr) return bdErr;
  var copyErr = dayGuard_(req, [req], req);
  if (copyErr) return copyErr;
  var purchErr = PURCHASE_GATE_BLOCKS_ ? purchaseGateRows_(user, [req]) : null;
  if (purchErr) return purchErr;

  var entry = {
    id: Utilities.getUuid(),
    date: req.date,
    sourceType: req.sourceType,
    sourceId: req.sourceId,
    locationId: scope.locationId,
    enteredBy: user.id,
    createdAt: new Date().toISOString(),
    productId: req.productId || null,
    cashSales: Number(req.cashSales || 0),
    deliveryFeeBankAmount: Number(req.deliveryFeeBankAmount || 0),
    posSales: Number(req.posSales || 0),
    // Sold on credit: counts toward total sales (byProduct, the daily trend,
    // the report totals) exactly like posSales does, but — same as posSales —
    // never enters computeNet_'s cash formula. No money has actually moved
    // yet, so there is nothing to hand up the collection chain for it.
    creditSales: Number(req.creditSales || 0),
    // Qty/unit price are optional, purely informational passthrough for the
    // client's "product-level" entry mode (qty x unitPrice = the amount
    // already folded into cashSales/posSales/deliveryFeeBankAmount above,
    // per whichever payment method the line was tagged with) — never
    // touched by computeNet_ or anything downstream, so there is nothing
    // here for a mismatch between these two and the real amount fields to
    // break; they exist only so a receipt/report can show the per-product
    // subtotal that produced the figure.
    qty: req.qty != null && req.qty !== '' ? Number(req.qty) : null,
    unitPrice: req.unitPrice != null && req.unitPrice !== '' ? Number(req.unitPrice) : null,
    // LPG cylinder exchange — independent of the cash formula, pure
    // physical-inventory counts (see CLAUDE.md "Cylinder tracking").
    cylindersOut: Number(req.cylindersOut || 0),
    cylindersIn: Number(req.cylindersIn || 0),
    note: String(req.note || '').slice(0, 1000),
    // rows saved together from one form share this, so the list can show
    // them as the one day's entry they are
    submissionId: req.submissionId ? String(req.submissionId).slice(0, 64) : null,
    consumedBy: null
  };
  var extra = nonSalesFields_(req);
  safeOwnKeys_(extra).forEach(function (k) { entry[k] = extra[k]; });
  // a sale beyond the stock on hand is saved and flagged, never refused (2026-10-18)
  var shorts = [];
  try { shorts = stampStockShorts_([entry]); } catch (x) { console.error('stock check: ' + x); shorts = []; }
  writeRow(SHEETS.ENTRIES, entry);
  missingTouch_([entry]);
  claimPhoto_(entry.directDepositPhotoId, entry.id);
  var directDeposit = entry.directDepositAmount > 0 ? recordDirectDeposit_(entry, user) : null;
  logAudit_('create_entry', user.id, entry.id);
  try { stockShortAfterSave_([entry], user); } catch (x) { console.error('stock short: ' + x); }
  return { ok: true, entry: entry, deposit: directDeposit, stockShorts: shorts };
}

// Bulk version of actionCreateEntry_ for CSV/Excel import — same per-row
// scope check and field shape, just looped, so a bad row can't silently
// corrupt a good one. Capped well under Apps Script's execution limit.
function actionImportEntries_(req, user) {
  var rows = Array.isArray(req.rows) ? req.rows : [];
  if (!rows.length) return { ok: false, error: 'invalid_input' };
  if (rows.length > 500) return { ok: false, error: 'too_many_rows' };
  // the area manager's branch day (2027): all of it is saved or none of it (branchDayPlan_)
  var bd = req.branchDay === true ? branchDayPlan_(req, rows, user) : null;
  if (bd && (!bd.ok || bd.already)) return bd;
  if (creditOverLines_(rows, !!bd)) return { ok: false, error: 'credit_over_lines' };
  var purchErr = PURCHASE_GATE_BLOCKS_ ? purchaseGateRows_(user, rows) : null;
  if (purchErr) return purchErr;
  // the same form sent twice is saved once
  var sids = {}; rows.forEach(function (r) { if (r && r.submissionId) sids[String(r.submissionId).slice(0, 64)] = 1; });
  var sidList = Object.keys(sids);
  // a dry run (2026-10-12) checks and works out the day exactly as a save would, and writes nothing
  var dry = req.dryRun === true, built = [], builtRow = [], photoTaken = {};
  if (!bd && !dry && sidList.length === 1 && rows.every(function (r) { return r && r.submissionId; }) && savedSubmission_(sidList[0]).filter(function (e) { return e.enteredBy === user.id; }).length) {
    return { ok: true, already: true, created: 0, total: rows.length, results: [] };
  }
  // open days on file, read before this batch writes: lines of this same batch
  // for one source and day belong together
  var dayTaken = {}, dayCopy = {};
  // form numbers already saved before this batch: such a row was sent before
  var sidBefore = {}; readSheet(SHEETS.ENTRIES).forEach(function (e) { if (e.submissionId && !e.voided) sidBefore[e.submissionId + '|' + e.sourceType + '|' + e.sourceId + '|' + e.date] = 1; });

  // "Product mode" on the client splits one real-world sale into several
  // rows in the same submission (e.g. a cash-tagged goods line plus a
  // separate delivery-tagged line) — so a delivery-only row here has to be
  // checked against its siblings in this same batch, not just itself.
  function batchHasSale(sourceType, sourceId, date) {
    return rows.some(function (row) {
      return (bd || (row.sourceType === sourceType && row.sourceId === sourceId)) && row.date === date &&
        (Number(row.cashSales || 0) > 0 || Number(row.posSales || 0) > 0 || Number(row.creditSales || 0) > 0);
    });
  }

  var results = [];
  var created = 0;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i] || {};
    if (!r.date || !r.sourceType || !r.sourceId) {
      results.push({ row: i, ok: false, error: 'source_required' });
      continue;
    }
    var scope = checkEntryScope_(user, r.sourceType, r.sourceId, r.date, bd && bd.onFile && bd.onFile[r.sourceType + ':' + r.sourceId] ? bd.locationId : null);
    if (!scope.ok) {
      results.push({ row: i, ok: false, error: scope.error });
      continue;
    }
    var rowDateErr = entryDateError_(r.sourceType, r.sourceId, r.date);
    if (rowDateErr) {
      results.push({ row: i, ok: false, error: rowDateErr });
      continue;
    }
    if (Number(r.deliveryFeeBankAmount || 0) > 0 &&
      !deliveryNeedsSale_(r.sourceType, r.sourceId, r.date, r.cashSales, r.posSales, batchHasSale(r.sourceType, r.sourceId, r.date), r.creditSales)) {
      results.push({ row: i, ok: false, error: 'delivery_without_sale' });
      continue;
    }
    var rowErr = (bd ? branchDayRowError_(bd, r, scope.locationId) : null)
      || checkNonSalesFields_(r, siblingCash_(rows, i, !!bd)) || checkDepositSlip_(r, user, scope.locationId, bd ? bd.freed : null)
      || (bd ? checkTransferSlip_(r, i, rows, user, bd.freed) : null);
    // the rows are written together after the loop: one slip photo still goes on one row only
    // (a branch day may carry one attachment for all its machines, the owner 2026-12-27; it still serves that one day only)
    if (!rowErr && !bd && r.directDepositPhotoId && Number(r.directDepositAmount || 0) > 0 && photoTaken[r.directDepositPhotoId]) rowErr = 'invalid_photo';
    if (rowErr) {
      results.push({ row: i, ok: false, error: rowErr });
      continue;
    }
    var dk = r.sourceType + '|' + r.sourceId + '|' + r.date;
    var clash = bd ? branchDayClash_(bd.day, true, r, scope.locationId) : branchDayGuard_(user, r, scope.locationId);
    if (clash) { results.push({ row: i, ok: false, error: clash.error, existingTxNo: clash.existingTxNo || '', enteredBy: clash.enteredBy || '' }); continue; }
    if (r.submissionId && sidBefore[String(r.submissionId).slice(0, 64) + '|' + dk]) { results.push({ row: i, ok: true, already: true }); continue; }
    if (!(dk in dayTaken)) dayTaken[dk] = !bd && r.submissionId && rows.some(function (x) { return x && x.sourceType === r.sourceType && x.sourceId === r.sourceId && x.date === r.date && entryHasSales_(x); }) ? openDayEntry_(r.sourceType, r.sourceId, r.date, r.submissionId, r) : null;
    if (dayTaken[dk]) {
      results.push({ row: i, ok: false, error: 'day_already_entered', existingTxNo: dayTaken[dk].txNo || '', enteredBy: dayTaken[dk].enteredBy });
      continue;
    }
    if (!(dk in dayCopy)) dayCopy[dk] = bd ? null : dayGuard_(req, rows, r); // a branch day is held as a whole (branchDayCopy_)
    if (dayCopy[dk]) { results.push(Object.assign({ row: i }, dayCopy[dk])); continue; }
    var entry = {
      id: Utilities.getUuid(),
      date: r.date,
      sourceType: r.sourceType,
      sourceId: r.sourceId,
      locationId: scope.locationId,
      enteredBy: user.id,
    createdAt: new Date().toISOString(),
      productId: r.productId || null,
      cashSales: Number(r.cashSales || 0),
      deliveryFeeBankAmount: Number(r.deliveryFeeBankAmount || 0),
      posSales: Number(r.posSales || 0),
      creditSales: Number(r.creditSales || 0),
      qty: r.qty != null && r.qty !== '' ? Number(r.qty) : null,
      unitPrice: r.unitPrice != null && r.unitPrice !== '' ? Number(r.unitPrice) : null,
      cylindersOut: Number(r.cylindersOut || 0),
      cylindersIn: Number(r.cylindersIn || 0),
      note: String(r.note || '').slice(0, 1000),
      submissionId: r.submissionId ? String(r.submissionId).slice(0, 64) : null,
      consumedBy: null
    };
    var rowExtra = nonSalesFields_(r);
    safeOwnKeys_(rowExtra).forEach(function (k) { entry[k] = rowExtra[k]; });
    if (bd) branchDayStamp_(bd, r, entry);
    if (entry.directDepositPhotoId && Number(entry.directDepositAmount || 0) > 0) photoTaken[entry.directDepositPhotoId] = true;
    built.push(entry);
    builtRow.push(i);
    results.push(dry ? { row: i, ok: true } : { row: i, ok: true, id: entry.id });
  }
  if (bd && built.length !== rows.length) return { ok: false, error: 'branch_day_rejected', dryRun: dry, total: rows.length, results: results };
  var bdCopy = bd ? branchDayCopy_(bd, req, rows) : null; // asked once the lines themselves are right
  if (bdCopy) return bdCopy;
  // a sale beyond the stock on hand is saved and flagged, never refused (2026-10-18);
  // the dry run returns the same flags, so the person sees them before saving
  var shorts = [];
  try { shorts = stampStockShorts_(built, builtRow); } catch (x) { console.error('stock check: ' + x); shorts = []; }
  if (dry) return { ok: true, dryRun: true, total: rows.length, results: results, breakdown: computeNet_(built), stockShorts: shorts, warnings: bd ? branchDayWarnings_(built) : undefined };
  // two steps (the owner, 2027-01-01): the person submits, sees the cash, and confirms it. What is saved is the figure
  // that was confirmed; a rate or price changed in between brings the day back to be looked at again
  if (bd) {
    var bdNet = Math.round(computeNet_(built).netCashOwed * 100) / 100;
    if (req.confirmedNet == null || req.confirmedNet === '' || !isFinite(Number(req.confirmedNet))) return { ok: false, error: 'confirm_required', net: bdNet };
    if (Math.abs(Number(req.confirmedNet) - bdNet) > 0.005) return { ok: false, error: 'confirm_changed', net: bdNet };
    built[0].confirmedNet = bdNet; built[0].confirmedAt = new Date().toISOString();
  }
  if (bd && bd.replace) voidApply_(bd.replace, user, bd.reason);
  built.forEach(function (entry) {
    writeRow(SHEETS.ENTRIES, entry);
    claimPhoto_(entry.directDepositPhotoId, entry.id); if (bd) claimPhoto_(entry.bankTransferPhotoId, entry.id);
    if (entry.directDepositAmount > 0) recordDirectDeposit_(entry, user);
    created++;
  });
  missingTouch_(built);
  logAudit_(bd ? 'branch_day_save' : 'import_entries', user.id, bd ? bd.locationId + ' ' + bd.date + ' ' + created + (bd.replace ? ' (corrects ' + (bd.correctedFrom || '') + ': ' + bd.reason + ')' : '') + ' confirmed ' + built[0].confirmedNet : created + '/' + rows.length);
  try { stockShortAfterSave_(built, user); } catch (x) { console.error('stock short: ' + x); }
  if (bd) return { ok: true, created: created, total: rows.length, results: results, stockShorts: shorts, breakdown: computeNet_(built), txNo: built[0].txNo || '' };
  return { ok: true, created: created, total: rows.length, results: results, stockShorts: shorts };
}

// ---------- The area manager's branch day: the store and every car, one save (2027) ----------
// importDailyEntries with branchDay:true. One branch, one business day, one form number:
// - all of it is saved or none of it, so a corrected retry never loses a line;
// - the branch's own money lines (الموازنة, credit, expenses, transfers) sit on its store row and are
//   checked against the cash and the units of the store and all its cars together;
// - a store or a car is entered once a day, and a branch day typed whole on the old form is never
//   added to by car, nor the other way round.
// config.branchDayFrom is the switch: the first business day entered this way. Empty = off, and every
// other path then works as it always did.
function branchDayFrom_() { var v = String(config_().branchDayFrom || ''); return invDateOk_(v) ? v : ''; }
function branchDayOn_(date) { var f = branchDayFrom_(); return !!f && String(date) >= f; }
// the branch managers use the page too: a switch of their own, off until an admin turns it on. Their day
// goes up as it always did, through the area manager (location_to_cluster).
function branchDayStores_() { return config_().branchDayStores === true; }
// who enters their days on the page
function branchDayUser_(user) { return user.role === 'cluster_manager' || (user.role === 'store_manager' && branchDayStores_()); }
// the branch a branch manager enters for, the same one checkEntryScope_ lets them enter
function branchDayOwnStore_(user) { var s = user.role === 'store_manager' ? storeOfManager_(user.id) : null; return s ? s.locationId : ''; }
// the store or car a source belongs to: a POS device is part of what it is mounted on
function dayUnitOf_(sourceType, sourceId, posMap, date) {
  if (sourceType === 'pos') { var p = trailAt_(posMap[sourceId], date); if (p && p.ownerId) return p.ownerType + ':' + p.ownerId; }
  return sourceType + ':' + sourceId;
}
// what makes a store or a car 'entered': its own sales. The branch's credit rides on the store row and
// says nothing about whether the store sold.
function unitSold_(e) { return e.branchDay === true ? Number(e.cashSales || 0) > 0 || Number(e.posSales || 0) > 0 || Number(e.qty || 0) > 0 : entryHasSales_(e); }
// a day's entries on file that count when another is saved, read once
function branchDayIndex_(date, ignore) {
  return { pos: posById_(), rows: readSheet(SHEETS.ENTRIES).filter(function (e) { return !e.voided && e.date === date && !(ignore && ignore[e.id]) && (e.noSales === true || unitSold_(e)); }) };
}
function branchDayClash_(day, split, r, locationId) {
  var sells = split ? Number(r.cashSales || 0) > 0 || Number(r.posSales || 0) > 0 || Number(r.qty || 0) > 0 : entryHasSales_(r);
  if (!sells && !(split && r.noSales === true)) return null;
  var unit = dayUnitOf_(r.sourceType, r.sourceId, day.pos, r.date);
  for (var i = 0; i < day.rows.length; i++) {
    var e = day.rows[i], code = null;
    if (!split && e.branchDay !== true) continue; // two entries of the old kind: the old rules
    if (dayUnitOf_(e.sourceType, e.sourceId, day.pos, e.date) === unit) code = split && e.branchDay !== true && e.sourceType === 'store' ? 'branch_day_whole' : 'day_already_entered';
    else if (split && e.branchDay !== true && e.sourceType === 'store' && e.locationId === locationId) code = 'branch_day_whole';
    else if (!split && r.sourceType === 'store' && e.locationId === locationId) code = 'branch_day_split';
    if (code) return { ok: false, error: code, existingTxNo: e.txNo || '', existingId: e.id, enteredBy: e.enteredBy };
  }
  return null;
}
// the other ways in (the old form, a file, the area upload): from the first branch day they take nothing, from
// nobody, the admin included, sales or money alone (2027-01-01, the owner: "if any one try to enter data after dec 31
// 2026 cant be"). Money that turns up after a day was sent goes on the next open day. An earlier day is never doubled.
function branchDayGuard_(user, r, locationId) {
  if (branchDayOn_(r.date)) return { ok: false, error: 'use_branch_day' };
  if (!entryHasSales_(r)) return null;
  var x = exec_(), k = 'bdDay_' + r.date + '_' + version_(SHEETS.ENTRIES);
  var day = x[k] || (x[k] = branchDayIndex_(r.date));
  return branchDayClash_(day, false, r, locationId);
}
// what holds for the whole request: who, which branch, which day, sent before, what it corrects
function branchDayPlan_(req, rows, user) {
  function no(error) { return { ok: false, error: error }; }
  if (!branchDayUser_(user)) return no('forbidden');
  var first = rows[0] || {}, sid = String(first.submissionId || ''), date = String(first.date || '');
  if (!sid || sid.length > 64) return no('invalid_input');
  if (!rows.every(function (r) { return r && r.submissionId === sid && r.date === date; })) return no('one_day_only');
  if (!invDateOk_(date)) return no('invalid_date');
  if (!branchDayOn_(date)) return no('feature_disabled');
  var loc = getById_(SHEETS.LOCATIONS, String(req.locationId || ''));
  if (!loc) return no('branch_required');
  if (user.role === 'store_manager' ? branchDayOwnStore_(user) !== loc.id : !clusterManagerOwnsCluster_(user.id, loc.clusterId)) return no('forbidden');
  // sent before (a second tap, an answer lost on the way): say what is on file, so the screen can compare
  var mine = savedSubmission_(sid);
  if (mine.length) {
    if (!mine.every(function (e) { return e.enteredBy === user.id && e.locationId === loc.id && e.date === date && e.branchDay === true; })) return no('submission_reused');
    return { ok: true, already: true, created: 0, total: rows.length, results: [], onFile: { count: mine.length, txNo: mine[0].txNo || '', breakdown: computeNet_(mine) } };
  }
  var bd = { ok: true, locationId: loc.id, date: date, freed: null, replace: null, reason: '', correctedFrom: '' };
  if (req.replaces) {
    var old = savedSubmission_(String(req.replaces));
    bd.reason = String(req.reason || '').trim().slice(0, 1000);
    if (!bd.reason) return no('reason_required');
    if (!old.length) return no('already_voided');
    if (!old.every(function (e) { return e.branchDay === true && e.locationId === loc.id && e.date === date; })) return no('one_day_only');
    var plan = voidPlan_(old.map(function (e) { return e.id; }), user);
    if (!plan.ok) return plan;
    bd.replace = plan; bd.correctedFrom = old[0].txNo || ''; bd.freed = Object.create(null);
    bd.onFile = Object.create(null);
    old.forEach(function (e) { bd.freed[e.id] = true; bd.onFile[e.sourceType + ':' + e.sourceId] = true; });
  }
  var seen = Object.create(null);
  rows.forEach(function (r) { var k = r.sourceType + ':' + r.sourceId, s = seen[k] || (seen[k] = {}); if (r.noSales === true) s.none = (s.none || 0) + 1; if (Number(r.cashSales || 0) > 0 || Number(r.posSales || 0) > 0 || Number(r.qty || 0) > 0) s.sales = true; });
  bd.seen = seen;
  bd.day = branchDayIndex_(date, bd.freed);
  return bd;
}
// The copied-day rule (copiedDay_), on the whole branch day: a car alone sells one or two products, too few to
// tell a copy by. The same store and cars with the same lines within COPY_DAYS_ is refused; an equal total, or
// today chosen after midnight, is asked about once.
function branchDayCopy_(bd, req, rows) {
  function n(v) { return Math.round(Number(v || 0) * 100); }
  function print(l) { var s = l.filter(unitSold_); return { n: s.length, total: s.reduce(function (a, e) { return a + n(e.cashSales) + n(e.posSales); }, 0), key: s.map(function (e) { return [e.sourceId, e.productId || '', n(e.qty), n(e.cashSales), n(e.posSales)].join(':'); }).sort().join('|') }; }
  var me = print(rows.map(function (r) { return Object.assign({}, r, { branchDay: true }); })); if (!me.n || !me.total) return null;
  var at = Date.parse(bd.date + 'T00:00:00Z'), days = Object.create(null), like = null;
  readSheet(SHEETS.ENTRIES).forEach(function (e) {
    if (e.voided || e.locationId !== bd.locationId || e.date === bd.date) return;
    if (Math.abs(Date.parse(e.date + 'T00:00:00Z') - at) / 864e5 > COPY_DAYS_) return;
    var k = e.date + '|' + (e.submissionId || e.batchId || e.txNo || e.date); (days[k] = days[k] || []).push(e);
  });
  for (var k in days) {
    var p = print(days[k]), f = days[k][0]; if (p.total !== me.total) continue;
    var hit = { ok: false, error: 'day_same_total', existingTxNo: f.txNo || '', existingDate: f.date, enteredBy: f.enteredBy || '' };
    if (me.n >= 3 && p.key === me.key) { hit.error = 'day_copied'; return hit; }
    like = like || hit;
  }
  if (bd.date === todayRiyadh_() && riyadhHour_() < NIGHT_UNTIL_ && req.nightOk !== true) return { ok: false, error: 'night_date_confirm' };
  return like && req.sameDayOk !== true ? like : null;
}
var BRANCH_DAY_MONEY_ = ['cashSales', 'posSales', 'creditSales', 'deliveryFeeBankAmount', 'otherCash', 'expenseAmount', 'directDepositAmount', 'discountAmount', 'bankTransferAmount', 'qty'];
function branchDayRowError_(bd, r, locationId) {
  if (locationId !== bd.locationId) return 'one_branch_only';
  if (r.sourceType !== 'store' && r.sourceType !== 'car') return 'invalid_input';
  var src = getById_(r.sourceType === 'store' ? SHEETS.STORES : SHEETS.CARS, r.sourceId);
  if (!src || src.active === false || src.sells === false) return 'source_inactive';
  var s = bd.seen[r.sourceType + ':' + r.sourceId];
  if (s && s.none && (s.sales || s.none > 1)) return 'no_sales_and_sales';
  var any = BRANCH_DAY_MONEY_.some(function (k) { return Number(r[k] || 0) !== 0; });
  if (r.noSales === true) return any ? 'no_sales_and_sales' : null;
  if (!any) return 'amount_required';
  var sold = Number(r.cashSales || 0) + Number(r.posSales || 0), qty = Number(r.qty || 0), price = Number(r.unitPrice || 0);
  if (sold > 0 || qty > 0) {
    // every sale names its product: no total without one, and the total is the quantity at the price
    if (!r.productId) return 'product_required';
    if (!(qty > 0)) return 'invalid_qty';
    if (!(price > 0)) return 'price_needed';
    if (!(Math.abs(qty * price - sold) <= 0.011)) return 'line_total_mismatch';
    var p = typeof r.productId === 'string' ? getById_(SHEETS.PRODUCTS, r.productId) : null;
    if (p && p.priceLocked && p.unitPrice != null && p.unitPrice !== '' && Math.abs(price - Number(p.unitPrice)) > 0.005) return 'price_locked';
  }
  if (Number(r.creditSales || 0) > 0 && !(Array.isArray(r.creditItems) && r.creditItems.length)) return 'product_required';
  // a bank transfer says whose it is: a normal customer or a Souq Gas customer (the owner, 2026-12-27)
  if (Number(r.bankTransferAmount || 0) > 0 && r.bankTransferKind !== 'normal' && r.bankTransferKind !== 'channel') return 'invalid_transfer_kind';
  // the الموازنة of a store or a car names one of its own devices; one with no device on file may name any of the branch's
  if (Number(r.directDepositAmount || 0) > 0 && r.directDepositPosId) {
    var mine = readSheet(SHEETS.POS).filter(function (m) { var o = trailAt_(m, r.date); return m.active !== false && o.ownerType === r.sourceType && o.ownerId === r.sourceId; });
    if (mine.length && !mine.some(function (m) { return m.id === r.directDepositPosId; })) return 'deposit_pos_mismatch';
  }
  return null;
}
// what each store and car sold, kept on the request so the deputy and the collector read it there
function branchDayUnits_(entries) {
  var m = Object.create(null), order = [];
  entries.forEach(function (e) {
    // its الموازنة: how much, on which device, and the receipt that proves it
    var card = Number(e.directDepositAmount || 0);
    // a customer's bank transfer, and the receipt that proves it
    var tr = Number(e.bankTransferAmount || 0);
    if (e.branchDay !== true || !(unitSold_(e) || e.noSales === true || card > 0 || tr > 0)) return;
    var k = e.sourceType + ':' + e.sourceId, u = m[k];
    if (!u) { u = m[k] = { type: e.sourceType, id: e.sourceId, qty: 0, sales: 0, seen: Object.create(null) }; order.push(k); }
    u.seen[e.date] = 1; if (e.noSales === true) u.none = true;
    if (card > 0) { u.card = Math.round((Number(u.card || 0) + card) * 100) / 100; (u.rc || (u.rc = [])).push({ f: e.directDepositPhotoId || '', a: card, p: e.directDepositPosId || '', r: e.directDepositRef || '' }); }
    if (tr > 0) { var tc = e.bankTransferCheck || {}; (u.tr || (u.tr = [])).push({ f: e.bankTransferPhotoId || '', a: tr, k: e.bankTransferKind || '', r: e.bankTransferRef || '', s: tc.status || '', v: tc.readAmount != null ? tc.readAmount : null }); }
    u.qty += Number(e.qty || 0); u.sales += Number(e.cashSales || 0) + Number(e.posSales || 0);
  });
  return order.map(function (k) { var u = m[k]; u.days = Object.keys(u.seen).length; delete u.seen; u.sales = Math.round(u.sales * 100) / 100; return u; });
}
// branches entered on the page with a store or a car still left out
function branchDayPartial_(date) {
  if (!branchDayOn_(date)) return [];
  var pos = posById_(), split = Object.create(null), whole = Object.create(null), done = Object.create(null), out = [];
  readSheet(SHEETS.ENTRIES).forEach(function (e) {
    if (e.voided || e.date !== date) return;
    if (e.branchDay === true) split[e.locationId] = true; else if (e.sourceType === 'store' && entryHasSales_(e)) whole[e.locationId] = true;
    if (unitSold_(e) || e.noSales === true) done[dayUnitOf_(e.sourceType, e.sourceId, pos, e.date)] = true;
  });
  var miss = Object.create(null);
  function look(type, s) {
    var at = trailAt_(s, date).locationId;
    if (s.active === false || s.sells === false || !split[at] || whole[at] || done[type + ':' + s.id]) return;
    if (s.createdAt) { var made = new Date(s.createdAt); if (!isNaN(made.getTime()) && riyadhDayOf_(made) > date) return; }
    (miss[at] || (miss[at] = [])).push({ type: type, id: s.id });
  }
  readSheet(SHEETS.STORES).forEach(function (s) { look('store', s); });
  readSheet(SHEETS.CARS).forEach(function (s) { look('car', s); });
  Object.keys(miss).forEach(function (id) { var l = getById_(SHEETS.LOCATIONS, id) || {}, a = l.clusterId ? getById_(SHEETS.CLUSTERS, l.clusterId) : null, st = storeOfLocation_(id); if (l.active !== false) out.push({ locationId: id, name: l.name || '', city: l.city || '', clusterId: l.clusterId || '', areaManagerUserId: a ? a.clusterManagerUserId || '' : '', branchManagerUserId: st ? st.storeManagerUserId || '' : '', missing: miss[id] }); });
  return out;
}
function branchDayStamp_(bd, r, entry) {
  entry.branchDay = true;
  if (r.noSales === true) entry.noSales = true;
  if (bd.replace) { entry.correctedFrom = bd.correctedFrom; entry.correctionReason = bd.reason; }
}
// said before saving, never a refusal: the manager confirms the figure
function branchDayWarnings_(built) {
  var t = computeNet_(built), w = [], sales = t.storeCash + t.carCash + t.posCash;
  if (t.bankTransfers > sales + 0.005) w.push('transfers_over_sales');
  if (t.netCashOwed < -0.005) w.push('net_below_zero');
  return w;
}
// Every branch of the person's areas on one day, with its store and cars: what is entered, what is not.
// Read only. An area manager sees their areas (all of them when no area is chosen), a branch manager their
// branch, head office all.
function actionBranchDayStatus_(req, user) {
  if (!branchDayUser_(user) && !isCompanyWide_(user.role)) return { ok: false, error: 'forbidden' };
  var date = String(req.date || '');
  if (!invDateOk_(date)) return { ok: false, error: 'invalid_date' };
  if (date > todayRiyadh_()) return { ok: false, error: 'future_date' };
  var wide = isCompanyWide_(user.role), own = branchDayOwnStore_(user), posMap = posById_(), by = Object.create(null), units = Object.create(null), branches = [], hand = Object.create(null);
  readSheet(SHEETS.LOCATIONS).forEach(function (l) {
    if (!wide && (user.role === 'store_manager' ? l.id !== own : !clusterManagerOwnsCluster_(user.id, l.clusterId))) return;
    var b = { locationId: l.id, active: l.active !== false, clusterId: l.clusterId || '', mode: 'none', units: [], entries: [], whole: null };
    by[l.id] = b; branches.push(b);
  });
  function unit(type, s) {
    var b = by[trailAt_(s, date).locationId]; if (!b || s.active === false || s.sells === false) return;
    var u = { type: type, id: s.id, status: 'missing', sales: 0, qty: 0, lines: 0, txNo: '' };
    if (s.createdAt) { var made = new Date(s.createdAt); if (!isNaN(made.getTime()) && riyadhDayOf_(made) > date) u.later = true; }
    units[type + ':' + s.id] = u; b.units.push(u);
  }
  readSheet(SHEETS.STORES).forEach(function (s) { unit('store', s); });
  readSheet(SHEETS.CARS).forEach(function (s) { unit('car', s); });
  // the last 30 days before this one: which products a branch sells and at what price, and what each
  // store and car usually sells in a day, so the page opens on the right columns and can ask about an odd figure
  var from30 = Utilities.formatDate(new Date(new Date(date + 'T12:00:00Z').getTime() - 30 * 864e5), 'UTC', 'yyyy-MM-dd'), usual = Object.create(null), daily = Object.create(null);
  var all = readSheet(SHEETS.ENTRIES), sold = Object.create(null);
  all.forEach(function (e) {
    if (e.voided) return;
    if (e.date === date && (unitSold_(e) || e.noSales === true)) sold[dayUnitOf_(e.sourceType, e.sourceId, posMap, e.date)] = true;
    var b = by[e.locationId]; if (!b) return;
    if (e.date < date && e.date >= from30 && e.productId && Number(e.qty || 0) > 0) {
      var ub = usual[e.locationId] || (usual[e.locationId] = Object.create(null)), up = ub[e.productId] || (ub[e.productId] = { n: 0, price: 0, at: '' });
      up.n++; if (Number(e.unitPrice || 0) > 0 && e.date >= up.at) { up.price = Number(e.unitPrice); up.at = e.date; }
      if (e.branchDay === true) { var dk = e.sourceType + ':' + e.sourceId, dd = daily[dk] || (daily[dk] = { q: 0, days: Object.create(null) }); dd.q += Number(e.qty); dd.days[e.date] = 1; }
      return;
    }
    if (e.date !== date) return;
    b.entries.push(e);
    if (e.branchDay !== true && e.sourceType === 'store' && entryHasSales_(e)) b.whole = b.whole || e;
    if (e.consumedBy) hand[e.consumedBy] = 1;
    // a car moved since then keeps its day on the branch it was entered at
    var k = dayUnitOf_(e.sourceType, e.sourceId, posMap, e.date), u = units[k];
    if (!u || b.units.indexOf(u) < 0) {
      if (!unitSold_(e) && e.noSales !== true) return;
      u = b.units.filter(function (x) { return x.type + ':' + x.id === k; })[0];
      if (!u) { u = { type: k.split(':')[0], id: k.slice(k.indexOf(':') + 1), status: 'missing', sales: 0, qty: 0, lines: 0, txNo: '', moved: true }; b.units.push(u); }
    }
    if (unitSold_(e)) { u.status = 'entered'; u.sales += Number(e.cashSales || 0) + Number(e.posSales || 0); u.qty += Number(e.qty || 0); u.lines++; u.txNo = u.txNo || e.txNo || ''; }
    else if (e.noSales === true && u.status === 'missing') { u.status = 'none'; u.txNo = e.txNo || ''; }
  });
  var hs = Object.create(null);
  var back = Object.create(null);
  var allH = Object.create(null);
  readSheet(SHEETS.HANDOFFS).forEach(function (h) {
    allH[h.id] = h; if (hand[h.id]) hs[h.id] = h;
    // returned by the deputy and not sent again: the page says why and sends the corrected day as its next version
    if (h.kind === 'cluster_to_collector' && h.status === 'returned' && !h.resubmittedAs && !h.supersededBy && h.locationId && by[h.locationId]) (h.sourceEntryIds || []).forEach(function (i) { back[i] = h; });
  });
  // the same for a day its branch manager entered: the request holds the branch's handover, not its lines
  Object.keys(allH).forEach(function (id) {
    var h = allH[id]; if (h.kind !== 'cluster_to_collector' || h.status !== 'returned' || h.resubmittedAs || h.supersededBy || !h.locationId || !by[h.locationId]) return;
    (h.sourceHandoffIds || []).forEach(function (x) { var up = allH[x]; if (up && up.kind === 'location_to_cluster' && !up.consumedBy) (up.sourceEntryIds || []).forEach(function (i) { back[i] = h; }); });
  });
  branches = branches.filter(function (b) { return b.active || b.entries.length; });
  var backBy = Object.create(null);
  all.forEach(function (e) { if (e.date === date && back[e.id]) backBy[back[e.id].locationId] = back[e.id]; });
  branches.forEach(function (b) {
    var rh = user.role === 'store_manager' ? null : backBy[b.locationId]; if (rh) b.returned = { id: rh.id, txNo: rh.txNo || '', reason: rh.returnReason || '', at: rh.deputyReturnedAt || null, own: (rh.sourceEntryIds || []).length > 0 };
    // entered at another branch that day: not missing here. Added after the day: it can still be entered, nobody waits for
    // it (the morning mail already counts this way, 2027-01-02, the owner: "why its pending")
    b.units = b.units.filter(function (u) { return u.status !== 'missing' || !sold[u.type + ':' + u.id]; });
    b.units.forEach(function (u) { if (u.status !== 'missing') delete u.later; });
    // a branch day typed whole on the old form covers the store and every car
    if (b.whole) b.units.forEach(function (u) { if (u.status === 'missing') u.status = 'whole'; });
    b.mode = b.whole ? 'whole' : b.entries.some(function (e) { return e.branchDay === true; }) ? 'split' : b.entries.length ? 'old' : 'none';
    b.done = b.units.filter(function (u) { return u.status !== 'missing' || u.later; }).length;
    b.net = computeNet_(b.entries).netCashOwed;
    b.sales = b.entries.reduce(function (s, e) { return s + Number(e.cashSales || 0) + Number(e.posSales || 0); }, 0);
    var subs = Object.create(null);
    b.entries.forEach(function (e) {
      // added later on the old form: part of the branch's cash, so the page lists it in the same sum
      if (e.branchDay !== true || !e.submissionId) { if (!b.whole) (b.late || (b.late = [])).push(e); return; }
      var s = subs[e.submissionId] || (subs[e.submissionId] = { submissionId: e.submissionId, txNo: e.txNo || '', mine: e.enteredBy === user.id, by: e.enteredBy, open: true, handoff: null, rows: [] });
      if (e.consumedBy) { s.open = false; var h = hs[e.consumedBy]; if (h) { s.handoff = { id: h.id, txNo: h.txNo || '', status: h.status, kind: h.kind }; if (h.kind === 'location_to_cluster' && Number(h.shortfall || 0)) s.handoff.short = Number(h.shortfall); var nx = h.kind === 'location_to_cluster' && h.consumedBy ? allH[h.consumedBy] : null; if (nx) s.handoff.next = nx.status; } }
      s.rows.push(e);
    });
    b.usual = usual[b.locationId] || {};
    b.units.forEach(function (u) { var d = daily[u.type + ':' + u.id], n = d ? Object.keys(d.days).length : 0; if (n >= 3) u.usualQty = Math.round(d.q / n * 10) / 10; });
    b.submissions = Object.keys(subs).map(function (k) { subs[k].net = computeNet_(subs[k].rows).netCashOwed; return subs[k]; });
    // cash of this day typed by the reader and not sent up yet
    b.toSend = b.entries.some(function (e) { return !e.consumedBy && e.enteredBy === user.id; });
    // and what the branch sent and the area manager received: it waits for them just the same
    if (user.role === 'cluster_manager' && b.submissions.some(function (s) { var h = s.handoff; return h && h.kind === 'location_to_cluster' && h.status === 'confirmed' && !h.next; })) b.toSend = true;
    delete b.entries; b.whole = b.whole ? { txNo: b.whole.txNo || '', enteredBy: b.whole.enteredBy } : null;
  });
  return { ok: true, date: date, from: branchDayFrom_(), branches: branches };
}


// Which day entries a person may read: the Entries screen and the global search share it.
function entriesScope_(user) {
  if (isCompanyWide_(user.role)) return function () { return true; };
  if (user.role === 'cluster_manager') {
    // clusterManagerOwnsCluster_'s rule, worked out once per area rather than per branch
    var locIds = Object.create(null), owned = Object.create(null), active = activeAreaOf_(user.id);
    readSheet(SHEETS.CLUSTERS).forEach(function (c) { if (c.clusterManagerUserId === user.id && (!active || active === c.id)) owned[c.id] = 1; });
    readSheet(SHEETS.LOCATIONS).forEach(function (l) { if (l.clusterId && owned[l.clusterId]) locIds[l.id] = 1; });
    var handled = entriesHandled_(user);
    return function (e) { return !!locIds[e.locationId] || !!handled[e.id]; };
  }
  if (user.role === 'store_manager') {
    var store = storeOfManager_(user.id), handled2 = entriesHandled_(user);
    return function (e) { return !!(store && e.locationId === store.locationId) || !!handled2[e.id]; };
  }
  if (user.role === 'driver' || user.role === 'branch_worker') return function (e) { return e.enteredBy === user.id; };
  return function () { return false; };
}
// The days a person handed over or received: a manager moved or replaced still sees them
// (2026-10-30: changing a branch's area or manager emptied both people's lists).
function entriesHandled_(user) {
  var m = Object.create(null);
  readSheet(SHEETS.HANDOFFS).forEach(function (h) {
    if ((h.fromUserId === user.id || h.toUserId === user.id) && inActiveArea_(user, h)) (h.sourceEntryIds || []).forEach(function (id) { m[id] = 1; });
  });
  return m;
}
// Which handovers a person may read on the Handovers screen: the global search shares it.
// Beyond his own, a manager reads his branches' handovers of his own level, whoever made them.
function handoffsScope_(user) {
  if (isCompanyWide_(user.role)) return function () { return true; };
  var locs = Object.create(null), kinds = {};
  if (user.role === 'cluster_manager') {
    var active = activeAreaOf_(user.id);
    readSheet(SHEETS.LOCATIONS).forEach(function (l) { if (l.clusterId && clusterManagerOwnsCluster_(user.id, l.clusterId) && (!active || l.clusterId === active)) locs[l.id] = 1; });
    kinds = { location_to_cluster: 1, cluster_to_collector: 1 };
  } else if (user.role === 'store_manager') {
    var st = storeOfManager_(user.id);
    if (st) locs[st.locationId] = 1;
    kinds = { car_to_location: 1, location_to_cluster: 1 };
  }
  return function (h) { return ((h.fromUserId === user.id || h.toUserId === user.id) && inActiveArea_(user, h)) || !!(kinds[h.kind] && h.locationId && locs[h.locationId] && h.status !== 'voided'); };
}

// The two biggest lists go out without their empty fields (2026-11-06, speed): a blank or null field reads the
// same on the client when it is missing (every check there is a truthiness or == null test), and the entries
// list was 10.8 MB on live. Only top-level fields of rows already read for this answer are touched.
// Big lists leave out what says nothing (2026-11-30, speed): empty values, and also zeros and false, which the
// screens read as Number(x || 0) / !x anyway (about a third of the entries' bytes). The fields where a zero and
// a missing value mean different things keep their zero: the client tests them with != null. canVoid is the
// server's own decision, so its false is said out loud too.
var LEAN_KEEP_ZERO_ = { amount: 1, originalAmount: 1, shortfall: 1, receivedAmount: 1, unitPrice: 1, carried: 1, canVoid: 1 };
function leanRows_(rows) {
  rows.forEach(function (r) {
    Object.keys(r).forEach(function (k) {
      var v = r[k];
      if (v === null || v === undefined || v === '' || ((v === false || v === 0) && !LEAN_KEEP_ZERO_[k])) delete r[k];
    });
  });
  return rows;
}
function actionListEntries_(req, user) {
  // one parse of the entries per request, shared with the journey below; the rows kept are copies,
  // since their lockState and stage are set here (2026-12-02, speed)
  var rows = copyRows_(readSheetRO_(SHEETS.ENTRIES).filter(entriesScope_(user)));
  // the area card's question (openBy) is about open days only: an open day is in no handover yet, so the
  // handovers sheet is read only when there is one to describe (2026-12-03, speed: 5 s on live for nothing)
  if (req.openBy) {
    rows = rows.filter(function (e) { return e.enteredBy === String(req.openBy) && !e.consumedBy && !e.voided; });
    if (!rows.length) return { ok: true, entries: [], cohort: {}, since: null, olderHidden: 0 };
  }

  if (req.locationId) rows = rows.filter(function (e) { return e.locationId === req.locationId; });
  if (req.date) rows = rows.filter(function (e) { return e.date === req.date; });

  rows.sort(function (a, b) { return new Date(b.updatedAt) - new Date(a.updatedAt); });
  // Where each entry stands, worked out here so the list and the rules can
  // never disagree: open (its author may still cancel it), submitted (in a
  // handover or batch awaiting the next level — locked), approved (the next
  // level confirmed it — locked for good), or voided.
  var hStatus = {}, bankMatched = {};
  readSheetRO_(SHEETS.HANDOFFS).forEach(function (h) {
    hStatus[h.id] = h.status;
    if (h.kind === 'deposit' && h.direct && h.reconciled && h.status !== 'voided') {
      (h.sourceEntryIds || []).forEach(function (id) { bankMatched[id] = true; });
    }
  });
  readSheet(SHEETS.AREA_BULK_BATCHES).forEach(function (b) { hStatus[b.id] = b.status; });
  rows.forEach(function (e) {
    var st = e.consumedBy ? hStatus[e.consumedBy] : null;
    e.lockState = e.voided ? 'voided'
      : !e.consumedBy ? 'open'
      : (st === 'confirmed' || st === 'completed' || st === 'deputy_approved') ? 'approved'
      : 'submitted';
    // why an open entry cannot be cancelled, when it cannot
    e.voidBlock = e.lockState !== 'open' ? null
      : e.enteredBy !== user.id ? 'not_author'
      : bankMatched[e.id] ? 'deposit_reconciled'
      : null;
    e.canVoid = e.lockState === 'open' && !e.voidBlock;
  });
  // the area card on Handovers needs only the area manager's own open days (req.openBy, 2026-12-02, speed: 2.7 MB for
  // an admin); a viewer still sees only what their scope allows
  if (req.openBy) rows = rows.filter(function (e) { return e.lockState === 'open' && e.enteredBy === String(req.openBy); });
  // recent history plus everything not yet approved (2026-11-06, speed): `since` keeps a day from that date on;
  // an open or submitted entry is kept whatever its date, so the work queue stays whole
  var since = req.since && /^\d{4}-\d{2}-\d{2}$/.test(String(req.since)) ? String(req.since) : '', older = 0;
  if (since) {
    // an older entry stays while its cash is anywhere short of the bank: approved at the first hop is not banked
    var walk = entryCohort_(rows.filter(function (e) { return String(e.date || '') < since && e.lockState === 'approved'; })).byEntry || {};
    rows = rows.filter(function (e) {
      var w = walk[e.id], banked = w && (w.s === 'deposited' || w.s === 'settled');
      var keep = String(e.date || '') >= since || e.lockState === 'open' || e.lockState === 'submitted' || (e.lockState === 'approved' && !banked);
      if (!keep) older++; return keep;
    });
  }
  // where each one stands now, from the same walk the journey uses, so the list
  // and the timeline cannot disagree (never lets a bad row break the list)
  try {
    var jc = jrCtx_(user);
    rows.forEach(function (e) { try { var sg = jrStage_(jc, e); if (sg) e.stage = sg; } catch (x) { /* the list still stands */ } });
  } catch (x) { /* the list still stands */ }
  // each entry's place in the chain and its share, for the Entries screen's key figures (2026-10-15)
  var coh = entryCohort_(rows).byEntry;
  return { ok: true, entries: leanRows_(rows).map(function (e) { if (e.createdAt && e.updatedAt) delete e.updatedAt; return e; }), cohort: coh, since: since || null, olderHidden: older };
}

// Cash or approvals still in motion around a person: entries they wrote
// that are not handed over yet, handoffs from or to them still open, and
// confirmed cash they received and have not passed on.
function personBusy_(userId) {
  if (!userId) return false;
  // open days that net to nothing hold no cash (a credit-only day cannot be handed over)
  var openDays = readSheet(SHEETS.ENTRIES).filter(function (e) { return e.enteredBy === userId && !e.consumedBy && !e.voided; });
  var byBranch = {};
  openDays.forEach(function (e) { (byBranch[e.locationId] = byBranch[e.locationId] || []).push(e); });
  if (Object.keys(byBranch).some(function (k) { return Math.abs(Number(computeNet_(byBranch[k]).netCashOwed || 0)) > 0.005; })) return true;
  return readSheet(SHEETS.HANDOFFS).some(function (h) {
    if (h.kind === 'deposit') return false;
    var open = h.status === 'pending' || h.status === 'disputed' || h.status === 'pending_deputy';
    if (open && (h.fromUserId === userId || h.toUserId === userId)) return true;
    return h.toUserId === userId && h.status === 'confirmed' && !h.consumedBy;
  });
}
// The same for a place: a branch, or one store / car / POS machine.
function placeBusy_(kind, id) {
  var entries = readSheet(SHEETS.ENTRIES).filter(function (e) { return !e.consumedBy && !e.voided; });
  if (kind === 'location') {
    if (entries.some(function (e) { return e.locationId === id; })) return true;
    return readSheet(SHEETS.HANDOFFS).some(function (h) {
      if (h.locationId !== id || h.kind === 'deposit') return false;
      return h.status === 'pending' || h.status === 'disputed' || (h.status === 'confirmed' && !h.consumedBy);
    });
  }
  if (entries.some(function (e) { return e.sourceType === kind && e.sourceId === id; })) return true;
  if (kind === 'car') {
    return readSheet(SHEETS.HANDOFFS).some(function (h) {
      return h.carId === id && (h.status === 'pending' || h.status === 'disputed' || (h.status === 'confirmed' && !h.consumedBy));
    });
  }
  return false;
}

function unconsumedEntriesForLocation_(locationId) {
  return readSheet(SHEETS.ENTRIES).filter(function (e) { return e.locationId === locationId && !e.consumedBy && !e.voided; });
}

// Gross "total sales" for one entry — cash + POS + credit, regardless of
// cash-collection risk. Used for report filtering/aggregation only; never
// for computeNet_'s cash-owed formula, which credit sales stay out of.
// A day's sales: the typed sales figure plus card sales. What was sold on
// credit is already inside the typed figure (see computeNet_), so adding
// creditSales again counted it twice (fixed 2026-09-28).
function entrySalesTotal_(e) {
  return Number(e.cashSales || 0) + Number(e.posSales || 0);
}

// mirrors the xlsx formula, extended to POS: a POS machine can also take cash
// (not just card) and can also carry its own delivery fee paid to the bank —
// both are real cash risk / real deductions exactly like a car's, so they
// feed the same net-cash formula. posSales stays card/bank-only, no cash risk.
// A store or car can carry its own mounted POS terminal too, so a store/car
// entry can also report card/bank posSales alongside its cash — same
// no-cash-risk treatment as a dedicated 'pos' source, just logged on the
// store's/car's own entry instead of a separate pos_machines row.
//
// Delivery fees apply to EVERY source type, including a branch store: the
// branch sells with delivery too, and the fee is paid to the bank, not held
// as cash. Restricting it to car/pos silently dropped a branch's (and an
// area manager's bulk-uploaded) delivery lines out of the formula.
//
// Three more things move cash at the source without being a sale:
//   otherCash  — money collected for something else (an old credit sale paid
//                off, a cylinder deposit, scrap): real cash in hand, so it is
//                ADDED to what must be handed over.
//   expenses   — cash paid out of the takings (fuel, a small repair): the
//                money is gone, so it is DEDUCTED.
//   directDeposit — cash taken straight to the bank at the source: already
//                banked, so it is DEDUCTED and only the remainder travels up
//                the handoff chain.
//
// netCashOwed = cash(branch+car+pos) + otherCash - deliveryFee + vatOnDelivery
//               - expenses - directDeposit - creditSales
// vatHist: pass the VAT history when calling once per entry, so config_ is read once (2026-10-15)
function computeNet_(entries, vatHist) {
  var storeCash = 0, carCash = 0, posCash = 0, deliveryFee = 0, posSales = 0, creditSales = 0;
  var otherCash = 0, expenses = 0, directDeposit = 0, bankTransfers = 0, creditDeliveryFees = 0, creditCommissions = 0;
  var channelDeliveryFees = 0, channelCommissions = 0, creditDeliveryUnpaid = 0, vatOnDelivery = 0, discounts = 0;
  vatHist = vatHist || vatHistory_();
  entries.forEach(function (e) {
    // The credit customer's delivery fee is earned but paid later with the goods,
    // never in cash: from 2026-10-04 it is shown with the sales AND taken off
    // again (the user: "we add it in sales but did not deduct it again"). A day
    // saved before then keeps the figure it was handed over with.
    if (Number(e.creditFeeRule) >= 2) creditDeliveryUnpaid += Number(e.creditDeliveryFee || 0);
    // each day at the VAT rate it was saved with
    var dFee = Number(e.deliveryFeeBankAmount || 0);
    if (dFee > 0) { var vr = entryVatRate_(e, vatHist); vatOnDelivery += dFee / (1 + vr) * vr; }
    channelDeliveryFees += Number(e.channelDeliveryFee || 0);
    channelCommissions += Number(e.channelCommission || 0);
    creditDeliveryFees += Number(e.creditDeliveryFee || 0);
    creditCommissions += Number(e.creditCommission || 0);
    bankTransfers += Number(e.bankTransferAmount || 0);
    // a discount given in cash comes off the cash (on a card line the card amount is already net)
    if (e.discountOnCard !== true) discounts += Number(e.discountAmount || 0);
    // A sale on credit is part of the day's takings figure the branch
    // enters, but no money came in for it — so it is DEDUCTED below,
    // exactly like an expense or a موازنة. (Until 2026-09-23 it was simply
    // excluded; that only works if the cash figure was typed net of
    // credit, which is not how the branches actually report.)
    creditSales += Number(e.creditSales || 0);
    deliveryFee += Number(e.deliveryFeeBankAmount || 0);
    posSales += Number(e.posSales || 0);
    otherCash += Number(e.otherCash || 0);
    expenses += Number(e.expenseAmount || 0);
    directDeposit += Number(e.directDepositAmount || 0);
    if (e.sourceType === 'store') storeCash += Number(e.cashSales || 0);
    else if (e.sourceType === 'car') carCash += Number(e.cashSales || 0);
    else if (e.sourceType === 'pos') posCash += Number(e.cashSales || 0);
  });
  // a customer's bank transfer is inside the sales figure like a credit
  // sale, but the money went straight to the bank: it comes off too
  var netCashOwed = storeCash + carCash + posCash + otherCash - deliveryFee + vatOnDelivery - expenses - directDeposit - creditSales - bankTransfers - creditCommissions
    // a credit customer's delivery fee: added, and on a day saved from 2026-10-04 taken off again
    + creditDeliveryFees - creditDeliveryUnpaid + channelDeliveryFees - channelCommissions - discounts;
  return {
    storeCash: storeCash, carCash: carCash, posCash: posCash, deliveryFee: deliveryFee,
    posSales: posSales, creditSales: creditSales, vatOnDelivery: vatOnDelivery,
    otherCash: otherCash, expenses: expenses, directDeposit: directDeposit, bankTransfers: bankTransfers,
    creditDeliveryFees: creditDeliveryFees, creditDeliveryUnpaid: creditDeliveryUnpaid, creditCommissions: creditCommissions,
    channelDeliveryFees: channelDeliveryFees, channelCommissions: channelCommissions, discounts: discounts, netCashOwed: netCashOwed
  };
}

// A cluster-to-collector handoff batches several already-confirmed
// location handoffs, and a deposit batches several cluster handoffs — each
// carries its own breakdown already, so the batch's breakdown is just their
// sum, never recomputed from entries (that would double-apply the VAT
// clawback). Without this, receivers only ever saw one flat total with no
// way to see what it was made of.
function sumBreakdowns_(breakdowns) {
  var out = { storeCash: 0, carCash: 0, posCash: 0, deliveryFee: 0, posSales: 0, creditSales: 0, vatOnDelivery: 0,
    otherCash: 0, expenses: 0, directDeposit: 0, bankTransfers: 0, creditDeliveryFees: 0, creditDeliveryUnpaid: 0, creditCommissions: 0, channelDeliveryFees: 0, channelCommissions: 0,
    shortfall: 0, discounts: 0, netCashOwed: 0 };
  breakdowns.forEach(function (b) {
    if (!b) return;
    out.shortfall += Number(b.shortfall || 0);
    out.discounts += Number(b.discounts || 0);
    out.channelDeliveryFees += Number(b.channelDeliveryFees || 0);
    out.channelCommissions += Number(b.channelCommissions || 0);
    out.creditCommissions += Number(b.creditCommissions || 0);
    out.creditDeliveryFees += Number(b.creditDeliveryFees || 0);
    out.creditDeliveryUnpaid += Number(b.creditDeliveryUnpaid || 0);
    out.bankTransfers += Number(b.bankTransfers || 0);
    out.storeCash += Number(b.storeCash || 0);
    out.carCash += Number(b.carCash || 0);
    out.posCash += Number(b.posCash || 0);
    out.deliveryFee += Number(b.deliveryFee || 0);
    out.posSales += Number(b.posSales || 0);
    out.creditSales += Number(b.creditSales || 0);
    out.vatOnDelivery += Number(b.vatOnDelivery || 0);
    out.otherCash += Number(b.otherCash || 0);
    out.expenses += Number(b.expenses || 0);
    out.directDeposit += Number(b.directDeposit || 0);
    out.netCashOwed += Number(b.netCashOwed || 0);
  });
  return out;
}

// A handover received short (or over) changes what travels on, so the
// difference becomes a part of the breakdown, added to any difference already
// in it from a stage below. Rewriting only netCashOwed (until 2026-10-03) left
// the parts adding up to the declared figure at every later stage: the
// statement said 600 while the amount said 580, and it read as the amount
// changing between stages.
function receivedBreakdown_(b, received, shortfall) {
  if (!b) return b;
  return Object.assign({}, b, { netCashOwed: received, shortfall: Math.round((Number(b.shortfall || 0) + shortfall) * 100) / 100 });
}

// ---------- Handoffs (the approval gate) ----------

function actionCreateHandoff_(req, user) {
  if (req.kind === 'car_to_location') return createCarHandoff_(req, user);
  if (req.kind === 'location_to_cluster') return createLocationHandoff_(req, user);
  if (req.kind === 'cluster_to_collector') return createClusterHandoff_(req, user);
  if (req.kind === 'collector_to_collector') return withCashLock_(function () { return createCollectorHandoff_(req, user); });
  return { ok: false, error: 'invalid_kind' };
}

// What a person holds as a collector: received from an area manager or from
// another collector, confirmed, not passed on or banked.
function collectorHeld_(userId) {
  return readSheet(SHEETS.HANDOFFS).filter(function (h) {
    return (h.kind === 'cluster_to_collector' || h.kind === 'collector_to_collector') && h.toUserId === userId && h.status === 'confirmed' && !h.consumedBy;
  });
}
// The areas a held sum came from, flattened: a collector handover carries the
// areas of what it passed on, so a deposit still names the area for every riyal.
function collectorPerCluster_(held) {
  var out = [];
  held.forEach(function (h) {
    if (h.kind === 'collector_to_collector' && Array.isArray(h.perCluster) && h.perCluster.length) {
      // a short or over receipt is spread over the areas in proportion, so the parts
      // add up to what was received and no area goes below zero
      var parts = h.perCluster.map(function (p) { return { clusterId: p.clusterId, amount: Number(p.amount || 0), breakdown: p.breakdown, perLocation: p.perLocation || [] }; });
      var was = parts.reduce(function (s, p) { return s + p.amount; }, 0), now = Number(h.amount || 0);
      if (was > 0 && Math.abs(now - was) > 0.005) {
        var left = Math.round(now * 100) / 100;
        parts.forEach(function (p, i) {
          var v = i === parts.length - 1 ? left : Math.round(p.amount * now / was * 100) / 100;
          p.amount = Math.max(0, v); left = Math.round((left - p.amount) * 100) / 100;
        });
      }
      out = out.concat(parts);
    } else out.push({ clusterId: h.clusterId, amount: h.amount, breakdown: h.breakdown, perLocation: h.perLocation || [] });
  });
  return out;
}
// A collector hands everything he holds to another collector (2026-10-11): when
// his branch was given a new collector, or he is leaving. The receiver confirms
// it like any handover (shortfall, dispute, second approval all apply).
function createCollectorHandoff_(req, user) {
  var to = getById_(SHEETS.USERS, String(req.toUserId || ''));
  if (!to) return { ok: false, error: 'not_found' };
  if (to.id === user.id) return { ok: false, error: 'conflict_of_interest' };
  if (to.role !== 'collector') return { ok: false, error: 'wrong_role' };
  if (to.active === false) return { ok: false, error: 'inactive_user' };
  // an admin hands on the cash of a collector who has left or cannot act, as with every other
  // hop: the holder stays the sender, the admin is on record, and the receiver confirms it
  var holderId = user.id;
  if (req.fromUserId && req.fromUserId !== user.id) {
    if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
    if (req.fromUserId === to.id) return { ok: false, error: 'conflict_of_interest' };
    if (!String(req.note || '').trim()) return { ok: false, error: 'note_required' };
    holderId = String(req.fromUserId);
  }
  var held = collectorHeld_(holderId);
  if (!held.length) return { ok: false, error: 'no_held_cash' };
  var gross = Math.round(held.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0) * 100) / 100;
  // money he already banked toward these requests (a part deposit) is not in his hands: the cash that moves is what is
  // left, the same figure as "cash with me", and the credit is used up by this handover (2026-12-23). A rejected or
  // cancelled handover gives the credit back with the requests (collectorCredit_ reads live ones only).
  var credit = collectorCredit_(holderId), amount = Math.round((gross - credit) * 100) / 100;
  if (!(amount > 0.004)) return { ok: false, error: 'no_held_cash' };
  var bd = sumBreakdowns_(held.map(function (x) { return x.breakdown; })), perC = collectorPerCluster_(held);
  if (Math.abs(credit) > 0.004) {
    bd = Object.assign({}, bd, { netCashOwed: amount });
    perC = collectorPerCluster_([{ kind: 'collector_to_collector', amount: amount, perCluster: perC }]);
  }
  var h = {
    id: Utilities.getUuid(), kind: 'collector_to_collector', fromUserId: holderId, createdBy: user.id, toUserId: to.id, amount: amount,
    breakdown: bd, perCluster: perC,
    note: String(req.note || '').trim().slice(0, 1000), sourceEntryIds: [], sourceHandoffIds: held.map(function (x) { return x.id; }),
    consumedBy: null, status: 'pending', createdAt: new Date().toISOString()
  };
  if (Math.abs(credit) > 0.004) h.creditUsed = credit;
  var dctx = hoDateCtx_();
  if (req.dryRun) return hoDryRun_(dctx, h);
  var derr = hoStampDate_(dctx, h, req.handoffDate, req.dateChangeReason, user);
  if (derr) return { ok: false, error: derr };
  writeRow(SHEETS.HANDOFFS, h);
  linkRows_(SHEETS.HANDOFFS, h.sourceHandoffIds, h.id);
  logAudit_('create_handoff', user.id, h.id);
  hoAuditDate_(h, user);
  notifyPending_(h);
  return { ok: true, handoff: h };
}

// The cycle the xlsx "Cycle" sheet actually describes starts one hop earlier
// than location_to_cluster: a driver physically hands the store manager
// what he owes the company first, and that handoff needs its own
// confirm/dispute gate exactly like every other hop in the chain — before
// this, a car's cash was just aggregated straight into the location's
// totals with no receiving-party confirmation at all, which was the
// "missed cycle".
// The driver nets it out himself before handing anything over — the
// delivery fee was paid to the bank directly and is the driver's own
// incentive to keep (per the xlsx note), except the VAT portion of it,
// which the company still claws back. So what actually changes hands here
// is cashSales - deliveryFeeBankAmount + vatOnDelivery (computeNet_'s
// netCashOwed for this car alone), not the raw cash figure — confirmed
// directly by the user against their own process (2026-09-13): a driver
// handing over the full, un-netted cash was wrong.
// The car an entry's cash rides in: the car itself, or the car a POS machine is
// mounted on (2026-09-29: every driver's POS sits on his car, so a driver's
// POS day must go through his own handover like a car day).
function entryCarId_(e, posById) {
  if (e.sourceType === 'car') return e.sourceId;
  if (e.sourceType === 'pos') { var p = trailAt_(posById[e.sourceId], e.date); if (p && p.ownerType === 'car') return p.ownerId; }
  return null;
}
// Whose cash an open day entry is (one rule for the three requests that sweep them, 2027): what the
// branch's area manager typed is his, handed on in his own request; never the driver's or the branch manager's.
function areaManagersEntry_(e, cluster) { return !!(cluster && cluster.clusterManagerUserId && e.enteredBy === cluster.clusterManagerUserId); }
function posById_() { var m = {}; readSheet(SHEETS.POS).forEach(function (p) { m[p.id] = p; }); return m; }

function areaManagersEntryAt_(e) { var l = getById_(SHEETS.LOCATIONS, e.locationId); return areaManagersEntry_(e, l && l.clusterId ? getById_(SHEETS.CLUSTERS, l.clusterId) : null); }
function createCarHandoff_(req, user) {
  var car = getById_(SHEETS.CARS, req.carId);
  if (!car) return { ok: false, error: 'not_found' };
  if (user.role !== 'admin' && user.role !== 'driver') return { ok: false, error: 'forbidden' };
  // Each day's cash belongs to who drove the car that day and goes to the branch it was sold at, so a transfer
  // in between never sends it to the new branch or puts it on the new driver (2027-01-02). The oldest goes first.
  var today = todayRiyadh_(), posMap = posById_(), held = readSheet(SHEETS.ENTRIES).filter(function (e) { return entryCarId_(e, posMap) === car.id && !e.consumedBy && !e.voided; })
    .filter(function (e) { return !areaManagersEntryAt_(e); })
    .sort(function (x, y) { return String(x.date).localeCompare(String(y.date)); });
  function who(e) { return trailAt_(car, e.date).driverUserId || ''; }
  if (user.role === 'driver') {
    held = held.filter(function (e) { return who(e) === user.id; });
    if (!held.length && trailAt_(car, today).driverUserId !== user.id) return { ok: false, error: 'forbidden' };
  }
  var first = held[0], holder = first ? who(first) : trailAt_(car, today).driverUserId;
  var location = getById_(SHEETS.LOCATIONS, first ? first.locationId : trailAt_(car, today).locationId);
  if (!location) return { ok: false, error: 'not_found' };
  var store = storeOfLocation_(location.id);
  if (!store || !store.storeManagerUserId) return { ok: false, error: 'no_store_manager' };
  if (store.storeManagerUserId === user.id) return { ok: false, error: 'conflict_of_interest' };
  var entries = held.filter(function (e) { return e.locationId === location.id && who(e) === holder; });
  if (!entries.length) return { ok: false, error: 'no_entries' };
  var totals = computeNet_(entries);
  if (totals.netCashOwed <= 0) return { ok: false, error: 'nothing_owed' };

  var handoff = {
    id: Utilities.getUuid(),
    kind: 'car_to_location',
    // the driver holds this cash, whoever pressed the button
    fromUserId: user.role === 'admin' ? holder : user.id,
    createdBy: user.id,
    toUserId: store.storeManagerUserId,
    locationId: location.id,
    carId: car.id,
    amount: totals.netCashOwed,
    breakdown: totals,
    sourceEntryIds: entries.map(function (e) { return e.id; }),
    sourceHandoffIds: [],
    consumedBy: null,
    status: 'pending',
    createdAt: new Date().toISOString()
  };
  var dctx = hoDateCtx_();
  if (req.dryRun) return hoDryRun_(dctx, handoff);
  var derr = hoStampDate_(dctx, handoff, req.handoffDate, req.dateChangeReason, user);
  if (derr) return { ok: false, error: derr };
  writeRow(SHEETS.HANDOFFS, handoff);
  linkRows_(SHEETS.ENTRIES, handoff.sourceEntryIds, handoff.id);
  logAudit_('create_handoff_car', user.id, handoff.id);
  hoAuditDate_(handoff, user);
  notifyPending_(handoff);
  return { ok: true, handoff: handoff };
}

function createLocationHandoff_(req, user) {
  var location = getById_(SHEETS.LOCATIONS, req.locationId);
  if (!location) return { ok: false, error: 'not_found' };

  if (user.role !== 'admin') {
    var storeCheck = storeOfManager_(user.id);
    if (user.role !== 'store_manager' || !storeCheck || storeCheck.locationId !== location.id) {
      return { ok: false, error: 'forbidden' };
    }
  }

  var cluster = getById_(SHEETS.CLUSTERS, location.clusterId);
  if (!cluster || !cluster.clusterManagerUserId) return { ok: false, error: 'no_cluster_manager' };
  if (cluster.clusterManagerUserId === user.id) return { ok: false, error: 'conflict_of_interest' };

  // A car entry normally has to clear its own driver -> store-manager
  // handoff first (createCarHandoff_ above) before it can be swept up into
  // this batch — the one exception is a car entry the store manager
  // entered themself (the "same person wears both hats" case the xlsx
  // notes call out: a store manager who is also the store sales rep and
  // just types the car's numbers in directly), which was never anyone
  // else's cash to hand over in the first place.
  var store = storeOfLocation_(location.id);
  var allUnconsumed = unconsumedEntriesForLocation_(location.id), posMap = posById_();
  var directEntries = allUnconsumed.filter(function (e) {
    // what the area manager entered for this branch is his cash, handed on
    // in his own request (createClusterHandoff_), never by the branch manager
    if (areaManagersEntry_(e, cluster)) return false;
    return !entryCarId_(e, posMap) || (store && e.enteredBy === store.storeManagerUserId);
  });

  var heldCarHandoffs = readSheet(SHEETS.HANDOFFS).filter(function (h) {
    return h.kind === 'car_to_location' && h.locationId === location.id && h.status === 'confirmed' && !h.consumedBy;
  });

  if (!directEntries.length && !heldCarHandoffs.length) return { ok: false, error: 'no_entries' };
  var totals = sumBreakdowns_([computeNet_(directEntries)].concat(heldCarHandoffs.map(function (h) { return h.breakdown; })));
  if (totals.netCashOwed <= 0) return { ok: false, error: 'nothing_owed' };

  var handoff = {
    id: Utilities.getUuid(),
    kind: 'location_to_cluster',
    fromUserId: user.role === 'admin' && store && store.storeManagerUserId ? store.storeManagerUserId : user.id,
    createdBy: user.id,
    toUserId: cluster.clusterManagerUserId,
    locationId: location.id,
    clusterId: cluster.id,
    amount: totals.netCashOwed,
    breakdown: totals,
    sourceEntryIds: directEntries.map(function (e) { return e.id; }),
    sourceHandoffIds: heldCarHandoffs.map(function (h) { return h.id; }),
    consumedBy: null,
    status: 'pending',
    createdAt: new Date().toISOString()
  };
  // what the store and each car sold, for a day entered on the page: it reaches the deputy with the money
  var lus = branchDayUnits_(directEntries); if (lus.length) handoff.units = lus;
  var dctx = hoDateCtx_();
  if (req.dryRun) return Object.assign(hoDryRun_(dctx, handoff), { amount: handoff.amount });
  var derr = hoStampDate_(dctx, handoff, req.handoffDate, req.dateChangeReason, user);
  if (derr) return { ok: false, error: derr };
  writeRow(SHEETS.HANDOFFS, handoff);
  linkRows_(SHEETS.ENTRIES, handoff.sourceEntryIds, handoff.id);
  linkRows_(SHEETS.HANDOFFS, handoff.sourceHandoffIds, handoff.id);
  logAudit_('create_handoff_location', user.id, handoff.id);
  hoAuditDate_(handoff, user);
  notifyPending_(handoff);
  return { ok: true, handoff: handoff };
}

// The area manager's request to the collectors: one handoff per branch, each
// to that branch's own collector (branchCollector_), so an area served by
// two collectors sends each of them only their branches' cash.
// req.locationId limits it to one branch; without it every branch with ready
// cash is sent. Each still waits for the Deputy Operations Manager
// (pending_deputy) before its collector sees it.
function createClusterHandoff_(req, user) {
  var cluster = getById_(SHEETS.CLUSTERS, req.clusterId);
  if (!cluster) return { ok: false, error: 'not_found' };
  if (user.role !== 'admin' && !clusterManagerOwnsCluster_(user.id, cluster.id)) return { ok: false, error: 'forbidden' };
  var areaLocIds = readSheet(SHEETS.LOCATIONS).filter(function (l) { return l.clusterId === cluster.id; })
    .map(function (l) { return l.id; });
  if (req.locationId && areaLocIds.indexOf(req.locationId) < 0) return { ok: false, error: 'not_found' };

  // A returned request is corrected and sent again as its next version
  // (2026-10-05): the returned row stays as it is (only resubmittedAs is
  // written on it), the new one carries the history.
  var prior = null, onlyLoc = req.locationId || null, correctionNote = '';
  if (req.resubmitOf) {
    prior = getById_(SHEETS.HANDOFFS, req.resubmitOf);
    var priorErr = resendError_(prior, cluster, user);
    if (priorErr) return { ok: false, error: priorErr };
    if (req.locationId && req.locationId !== prior.locationId) return { ok: false, error: 'invalid_location' };
    correctionNote = String(req.correctionNote || '').trim();
    if (!req.dryRun && (!correctionNote || correctionNote.length > 1000)) return { ok: false, error: 'note_required' };
    onlyLoc = prior.locationId;
  }
  function wanted(locId) { return !onlyLoc || locId === onlyLoc; }

  var held = readSheet(SHEETS.HANDOFFS).filter(function (h) {
    return h.kind === 'location_to_cluster' && h.clusterId === cluster.id && h.status === 'confirmed' && !h.consumedBy && wanted(h.locationId);
  });
  // A branch day the area manager entered himself is cash he collected
  // himself: it travels in his own request, not through the branch
  // manager's handover (createLocationHandoff_ leaves it out).
  var ownEntries = readSheet(SHEETS.ENTRIES).filter(function (e) {
    return !e.consumedBy && !e.voided && areaManagersEntry_(e, cluster) && areaLocIds.indexOf(e.locationId) >= 0 && wanted(e.locationId);
  });
  if (!held.length && !ownEntries.length) return { ok: false, error: prior ? 'nothing_owed' : 'no_held_cash' };

  var groups = {}, order = [];
  function group(locId) {
    if (!groups[locId]) { groups[locId] = { locationId: locId, held: [], own: [] }; order.push(locId); }
    return groups[locId];
  }
  held.forEach(function (h) { group(h.locationId).held.push(h); });
  ownEntries.forEach(function (e) { group(e.locationId).own.push(e); });

  // settle every branch before writing anything: one branch without a
  // collector stops the request rather than sending half of it
  var plans = [];
  for (var i = 0; i < order.length; i++) {
    var g = groups[order[i]];
    var perLocation = g.held.map(function (h) {
      var pl = { locationId: h.locationId, amount: h.amount, breakdown: h.breakdown };
      if (h.units && h.units.length) pl.units = h.units;
      return pl;
    });
    if (g.own.length) {
      var t = computeNet_(g.own);
      var own = { locationId: g.locationId, amount: t.netCashOwed, breakdown: t, enteredByAreaManager: true }, us = branchDayUnits_(g.own);
      if (us.length) own.units = us;
      perLocation.push(own);
    }
    var amount = perLocation.reduce(function (s, p) { return s + Number(p.amount || 0); }, 0);
    // a branch whose ready cash nets to nothing stays ready; its next day nets it off
    if (amount <= 0) continue;
    var collectorId = branchCollector_(g.locationId);
    if (!collectorId) return { ok: false, error: 'no_collector', locationId: g.locationId };
    if (collectorId === user.id || collectorId === cluster.clusterManagerUserId) return { ok: false, error: 'conflict_of_interest', locationId: g.locationId };
    plans.push({ g: g, perLocation: perLocation, amount: amount, collectorId: collectorId });
  }
  if (!plans.length) return { ok: false, error: 'nothing_owed' };

  var pctx = hoDateCtx_(), nowIso = new Date().toISOString();
  var dmap = (req.handoffDates && typeof req.handoffDates === 'object') ? req.handoffDates : {};
  for (var pi = 0; pi < plans.length; pi++) {
    var pp = plans[pi];
    var cand = { createdAt: nowIso, sourceEntryIds: pp.g.own.map(function (e) { return e.id; }), sourceHandoffIds: pp.g.held.map(function (h) { return h.id; }) };
    if (req.dryRun) { pp.dates = hoDateInfo_(pctx, cand); continue; }
    var dgiven = Object.prototype.hasOwnProperty.call(dmap, pp.g.locationId) ? dmap[pp.g.locationId] : req.handoffDate;
    var rmap = (req.dateChangeReasons && typeof req.dateChangeReasons === 'object') ? req.dateChangeReasons : {};
    var dreason = Object.prototype.hasOwnProperty.call(rmap, pp.g.locationId) ? rmap[pp.g.locationId] : req.dateChangeReason;
    var derr = hoStampDate_(pctx, cand, dgiven, dreason, user);
    if (derr) return { ok: false, error: derr, locationId: pp.g.locationId };
    pp.stamp = cand;
  }
  if (req.dryRun) return { ok: true, dryRun: true, previews: plans.map(function (p) { return { locationId: p.g.locationId, amount: Math.round(p.amount * 100) / 100, dates: p.dates }; }) };
  var handoffs = plans.map(function (p) {
    var handoff = {
      id: Utilities.getUuid(),
      kind: 'cluster_to_collector',
      fromUserId: user.role === 'admin' ? cluster.clusterManagerUserId : user.id,
      createdBy: user.id,
      toUserId: p.collectorId,
      clusterId: cluster.id,
      locationId: p.g.locationId,
      amount: p.amount,
      breakdown: sumBreakdowns_(p.perLocation.map(function (x) { return x.breakdown; })),
      perLocation: p.perLocation,
      sourceEntryIds: p.g.own.map(function (e) { return e.id; }),
      sourceHandoffIds: p.g.held.map(function (h) { return h.id; }),
      consumedBy: null,
      // the Deputy Operations Manager validates it before the collector sees it
      status: 'pending_deputy',
      createdAt: new Date().toISOString()
    };
    if (prior) {
      handoff.resubmitOf = prior.id;
      handoff.revision = Number(prior.revision || 1) + 1;
      handoff.correctionNote = correctionNote;
      handoff.history = (prior.history || []).concat([{
        revision: Number(prior.revision || 1), amount: prior.amount, perLocation: prior.perLocation || [],
        returnReason: prior.returnReason || '', returnedBy: prior.deputyReturnedBy || null,
        returnedAt: prior.deputyReturnedAt || null, correctionNote: prior.correctionNote || ''
      }]);
    }
    HO_DATE_FIELDS_.forEach(function (k) { if (p.stamp[k] !== undefined) handoff[k] = p.stamp[k]; });
    writeRow(SHEETS.HANDOFFS, handoff);
    linkRows_(SHEETS.HANDOFFS, handoff.sourceHandoffIds, handoff.id);
    linkRows_(SHEETS.ENTRIES, handoff.sourceEntryIds, handoff.id);
    // any other returned request of this branch and area manager can no longer
    // be resent: the cash it released is in this one now
    readSheet(SHEETS.HANDOFFS).forEach(function (r) {
      if (r.kind === 'cluster_to_collector' && r.status === 'returned' && !r.resubmittedAs && !r.supersededBy &&
        r.locationId === p.g.locationId && r.fromUserId === handoff.fromUserId && (!prior || r.id !== prior.id)) {
        r.supersededBy = handoff.id;
        writeRow(SHEETS.HANDOFFS, r);
      }
    });
    if (prior && !prior.resubmittedAs) { prior.resubmittedAs = handoff.id; writeRow(SHEETS.HANDOFFS, prior); }
    logAudit_(prior ? 'area_handoff_resubmit' : 'create_handoff_cluster', user.id, handoff.id);
    hoAuditDate_(handoff, user);
    notifyDeputyPendingHandoff_(handoff);
    return handoff;
  });
  return { ok: true, handoff: handoffs[0], handoffs: handoffs };
}

// Why a returned area request cannot be corrected and sent again by this
// person, or null. The returned row is never edited: the only thing written on
// it is resubmittedAs (or supersededBy when a normal request took its cash).
function resendError_(prior, cluster, user) {
  if (!prior || prior.kind !== 'cluster_to_collector') return 'not_found';
  if (prior.clusterId !== cluster.id) return 'forbidden';
  if (user.role !== 'admin' && prior.fromUserId !== user.id) return 'forbidden';
  if (prior.status !== 'returned') return 'not_returned';
  // made before per-branch requests: it spans several branches, so it is not resent
  if (!prior.locationId) return 'legacy_request';
  if (prior.resubmittedAs) return 'already_resubmitted';
  if (prior.supersededBy) return 'superseded';
  // its branch handovers or entries already went into another request
  var gone = (prior.sourceHandoffIds || []).some(function (id) {
    var sh = getById_(SHEETS.HANDOFFS, id);
    return sh && sh.consumedBy;
  }) || (prior.sourceEntryIds || []).some(function (id) {
    var e = getById_(SHEETS.ENTRIES, id);
    return e && !e.voided && e.consumedBy;
  });
  return gone ? 'superseded' : null;
}

// ---------- Area-manager bulk upload -> Deputy Operations Manager approval ----------
// A deliberate, toggleable exception to the normal chain above, for when a
// cluster's drivers/store managers genuinely can't use the app themselves:
// the Area (cluster) Manager uploads the whole cluster's day at once, and
// one Deputy Operations Manager sign-off replaces what would otherwise be a
// location_to_cluster handoff AND a cluster_to_collector handoff. Off by
// default (areaManagerBulkUploadEnabled_(), Code.gs). See CLAUDE.md.

// A parallel function to checkEntryScope_, deliberately NOT a branch added
// to it — a cluster_manager branch in checkEntryScope_ itself would silently
// let cluster managers use the ordinary single-entry/single-location-import
// actions too, a real widening of authority that would stay live even with
// this feature's toggle off (checkEntryScope_ has no knowledge of the
// config flag).
function checkClusterBulkEntryScope_(user, clusterId, sourceType, sourceId, date) {
  if (!areaManagerBulkUploadEnabled_()) return { ok: false, error: 'feature_disabled' };
  if (user.role !== 'cluster_manager' && user.role !== 'admin') return { ok: false, error: 'forbidden' };
  if (user.role === 'cluster_manager' && !clusterManagerOwnsCluster_(user.id, clusterId)) {
    return { ok: false, error: 'forbidden' };
  }
  var locationId = resolveSourceLocation_(sourceType, sourceId, date);
  if (!locationId) return { ok: false, error: 'not_found' };
  var loc = getById_(SHEETS.LOCATIONS, locationId);
  if (!loc || loc.clusterId !== clusterId) return { ok: false, error: 'forbidden' };
  if (loc.active === false) return { ok: false, error: 'branch_inactive' };
  return { ok: true, locationId: locationId };
}

// Same row shape and per-row checks as actionImportEntries_, but scoped to
// one cluster and, unlike that action, all-or-nothing: the Deputy reviewing
// this batch has no per-row visibility into what might have been silently
// skipped, so a batch with any bad row is rejected whole, nothing written,
// and the area manager fixes the file and resubmits clean.
//
// req.dryRun: true runs every validation and computes the exact same
// breakdown/perLocation the Deputy will eventually see, WITHOUT writing
// anything — no entries, no batch row, no email. This lets the area
// manager review the real, server-computed numbers (the same computeNet_
// formula, not a client-side reimplementation that could drift from it)
// before committing. The client calls this first for the preview, then
// calls again without dryRun (identical payload) to actually submit.
function actionBulkSubmitAreaBatch_(req, user) {
  if (!areaManagerBulkUploadEnabled_()) return { ok: false, error: 'feature_disabled' };
  var cluster = getById_(SHEETS.CLUSTERS, req.clusterId);
  if (!cluster) return { ok: false, error: 'not_found' };
  if (user.role !== 'admin' && (user.role !== 'cluster_manager' || !clusterManagerOwnsCluster_(user.id, cluster.id))) {
    return { ok: false, error: 'forbidden' };
  }

  var bulkPurch = PURCHASE_GATE_BLOCKS_ ? purchaseGateRows_(user, Array.isArray(req.rows) ? req.rows : []) : null;
  if (bulkPurch) return bulkPurch;

  // A batch the deputy rejected is corrected and sent again as itself
  // (2026-10-05): same id, its next version, the rejected version kept on it.
  var prior = null;
  if (req.resubmitOf) {
    prior = getById_(SHEETS.AREA_BULK_BATCHES, req.resubmitOf);
    var priorErr = resubmitError_(prior, user);
    if (priorErr) return { ok: false, error: priorErr };
    if (prior.clusterId !== cluster.id) return { ok: false, error: 'forbidden' };
  }

  var rows = Array.isArray(req.rows) ? req.rows : [];
  if (!rows.length) return { ok: false, error: 'invalid_input' };
  if (rows.length > 500) return { ok: false, error: 'too_many_rows' };

  function batchHasSale(sourceType, sourceId, date) {
    return rows.some(function (row) {
      return row.sourceType === sourceType && row.sourceId === sourceId && row.date === date &&
        (Number(row.cashSales || 0) > 0 || Number(row.posSales || 0) > 0 || Number(row.creditSales || 0) > 0);
    });
  }

  var prepared = [], copyOf = {};
  var errors = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i] || {};
    if (!r.date || !r.sourceType || !r.sourceId) {
      errors.push({ row: i, error: 'source_required' });
      continue;
    }
    var scope = checkClusterBulkEntryScope_(user, cluster.id, r.sourceType, r.sourceId, r.date);
    if (!scope.ok) {
      errors.push({ row: i, error: scope.error });
      continue;
    }
    var bulkDateErr = entryDateError_(r.sourceType, r.sourceId, r.date);
    if (bulkDateErr) {
      errors.push({ row: i, error: bulkDateErr });
      continue;
    }
    var bulkClash = branchDayGuard_(user, r, scope.locationId);
    if (bulkClash) { errors.push({ row: i, error: bulkClash.error, existingTxNo: bulkClash.existingTxNo || '', enteredBy: bulkClash.enteredBy || '' }); continue; }
    // a branch day already on file (entered at the branch, or in another area upload) is not entered again
    var areaDup = readSheet(SHEETS.ENTRIES).filter(function (e) { return !e.voided && e.sourceType === r.sourceType && e.sourceId === r.sourceId && e.date === r.date && entryHasSales_(e) && (!req.resubmitOf || e.batchId !== req.resubmitOf); })[0];
    if (areaDup) {
      errors.push({ row: i, error: 'day_already_entered', existingTxNo: areaDup.txNo || '', enteredBy: areaDup.enteredBy });
      continue;
    }
    var ck = r.sourceType + '|' + r.sourceId + '|' + r.date;
    if (!(ck in copyOf)) copyOf[ck] = copiedDay_(rows, r.sourceType, r.sourceId, r.date, function (e) { return req.resubmitOf && e.batchId === req.resubmitOf; });
    if (copyOf[ck] && copyOf[ck].sure) {
      errors.push({ row: i, error: 'day_copied', existingTxNo: copyOf[ck].txNo, existingDate: copyOf[ck].date, enteredBy: copyOf[ck].enteredBy });
      continue;
    }
    if (Number(r.deliveryFeeBankAmount || 0) > 0 &&
      !deliveryNeedsSale_(r.sourceType, r.sourceId, r.date, r.cashSales, r.posSales, batchHasSale(r.sourceType, r.sourceId, r.date), r.creditSales)) {
      errors.push({ row: i, error: 'delivery_without_sale' });
      continue;
    }
    var nonSales = checkNonSalesFields_(r, siblingCash_(rows, i));
    if (nonSales) {
      errors.push({ row: i, error: nonSales });
      continue;
    }
    prepared.push({ row: r, locationId: scope.locationId });
  }
  if (errors.length) return { ok: false, error: 'invalid_rows', results: errors };
  if (creditOverLines_(rows)) return { ok: false, error: 'credit_over_lines' };

  var batchId = prior ? prior.id : Utilities.getUuid();
  var isDryRun = !!req.dryRun;
  var entries = prepared.map(function (p) {
    var r = p.row;
    var e = {
      id: Utilities.getUuid(),
      date: r.date,
      sourceType: r.sourceType,
      sourceId: r.sourceId,
      locationId: p.locationId,
      enteredBy: user.id,
    createdAt: new Date().toISOString(),
      productId: r.productId || null,
      cashSales: Number(r.cashSales || 0),
      deliveryFeeBankAmount: Number(r.deliveryFeeBankAmount || 0),
      posSales: Number(r.posSales || 0),
      creditSales: Number(r.creditSales || 0),
      qty: r.qty != null && r.qty !== '' ? Number(r.qty) : null,
      unitPrice: r.unitPrice != null && r.unitPrice !== '' ? Number(r.unitPrice) : null,
      cylindersOut: Number(r.cylindersOut || 0),
      cylindersIn: Number(r.cylindersIn || 0),
      note: String(r.note || '').slice(0, 1000),
      batchId: batchId,
      consumedBy: batchId,
      voided: false
    };
    var rowExtra = nonSalesFields_(r);
    safeOwnKeys_(rowExtra).forEach(function (k) { e[k] = rowExtra[k]; });
    return e;
  });

  var byLocation = {};
  entries.forEach(function (e) {
    if (!byLocation[e.locationId]) byLocation[e.locationId] = [];
    byLocation[e.locationId].push(e);
  });
  var perLocation = Object.keys(byLocation).map(function (locationId) {
    var t = computeNet_(byLocation[locationId]);
    return { locationId: locationId, amount: t.netCashOwed, breakdown: t };
  });
  var breakdown = sumBreakdowns_(perLocation.map(function (p) { return p.breakdown; }));

  var batch = {
    id: batchId,
    clusterId: cluster.id,
    uploadedBy: user.id,
    createdAt: new Date().toISOString(),
    status: 'pending_deputy',
    entryIds: entries.map(function (e) { return e.id; }),
    breakdown: breakdown,
    perLocation: perLocation,
    rejectionNote: null,
    deputyActedBy: null,
    deputyActedAt: null,
    resultHandoffId: null
  };

  if (prior) {
    batch.createdAt = prior.createdAt;
    batch.resubmittedAt = new Date().toISOString();
    batch.revision = Number(prior.revision || 1) + 1;
    batch.history = (prior.history || []).concat([{
      revision: Number(prior.revision || 1), entryIds: prior.entryIds, netCashOwed: prior.breakdown ? prior.breakdown.netCashOwed : 0,
      rejectionNote: prior.rejectionNote || '', rejectedBy: prior.deputyActedBy || null, rejectedAt: prior.deputyActedAt || null,
      submittedAt: prior.resubmittedAt || prior.createdAt
    }]);
  }

  // a sale beyond the stock on hand is uploaded and flagged, never refused (2026-10-18);
  // the dry run shows the same flags. A rejected version's lines are voided already.
  var shorts = [];
  try { shorts = stampStockShorts_(entries); } catch (x) { console.error('stock check: ' + x); shorts = []; }

  if (isDryRun) {
    return { ok: true, dryRun: true, batch: batch, stockShorts: shorts };
  }

  if (prior) {
    // two taps on "send again" must not both go through
    var lock = scriptLock_(), heldAlready = lock.hasLock ? lock.hasLock() : false;
    if (!heldAlready) lock.waitLock(30000);
    try {
      var fresh = getById_(SHEETS.AREA_BULK_BATCHES, prior.id);
      var freshErr = resubmitError_(fresh, user);
      if (freshErr) return { ok: false, error: freshErr };
      entries.forEach(function (e) { writeRow(SHEETS.ENTRIES, e); }); missingTouch_(entries);
      writeRow(SHEETS.AREA_BULK_BATCHES, batch);
    } finally { if (!heldAlready) { try { lock.releaseLock(); } catch (e) {} } }
    logAudit_('resubmit_area_batch', user.id, batch.id + ' v' + batch.revision);
    try { stockShortAfterSave_(entries, user); } catch (x) { console.error('stock short: ' + x); }
    notifyDeputyPendingBatch_(batch);
    return { ok: true, batch: batch, stockShorts: shorts };
  }

  entries.forEach(function (e) { writeRow(SHEETS.ENTRIES, e); }); missingTouch_(entries);
  writeRow(SHEETS.AREA_BULK_BATCHES, batch);
  logAudit_('bulk_submit_area_batch', user.id, batch.id);
  try { stockShortAfterSave_(entries, user); } catch (x) { console.error('stock short: ' + x); }
  notifyDeputyPendingBatch_(batch);
  return { ok: true, batch: batch, stockShorts: shorts };
}

// Why a batch cannot be corrected and sent again by this person, or null.
function resubmitError_(batch, user) {
  if (!batch) return 'not_found';
  if (batch.uploadedBy !== user.id && user.role !== 'admin') return 'forbidden';
  if (user.role === 'cluster_manager' && activeAreaOf_(user.id) && batch.clusterId !== activeAreaOf_(user.id)) return 'other_area';
  if (batch.status !== 'deputy_rejected') return 'not_rejected';
  return null;
}
// The fields an area row is sent with; the rest of an entry is worked out again.
var BATCH_ROW_FIELDS_ = ['date', 'sourceType', 'sourceId', 'productId', 'qty', 'unitPrice', 'cashSales', 'posSales', 'creditSales',
  'creditCustomerId', 'channelQtys', 'channelComRates', 'deliveryFeeBankAmount', 'deliveryNote', 'otherCash', 'otherCashItemId',
  'otherCashReason', 'expenseAmount', 'expenseItemId', 'expenseReason', 'directDepositAmount', 'directDepositRef', 'directDepositNote',
  'directDepositPosId', 'paymentCustomerId', 'discountAmount', 'discountReason', 'discountOnCard', 'discountNote', 'bankTransferAmount', 'bankTransferKind', 'bankTransferChannelId', 'cylindersOut', 'cylindersIn', 'note'];
function actionAreaBatchRows_(req, user) {
  var batch = getById_(SHEETS.AREA_BULK_BATCHES, req.id);
  var err = resubmitError_(batch, user);
  if (err) return { ok: false, error: err };
  var byId = Object.create(null);
  readSheet(SHEETS.ENTRIES).forEach(function (e) { byId[e.id] = e; });
  var rows = (batch.entryIds || []).map(function (id) { return byId[id]; }).filter(Boolean).map(function (e) {
    var r = {};
    BATCH_ROW_FIELDS_.forEach(function (k) { if (e[k] != null && e[k] !== '' && e[k] !== 0) r[k] = e[k]; });
    if (e.creditItems) r.creditItems = e.creditItems.map(function (it) { return { productId: it.productId, qty: it.qty, unitPrice: it.unitPrice }; });
    return r;
  });
  return { ok: true, batch: batch, rows: rows };
}

function actionListAreaBulkBatches_(req, user) {
  var rows = readSheet(SHEETS.AREA_BULK_BATCHES);
  if (user.role === 'cluster_manager') {
    rows = rows.filter(function (b) { return b.uploadedBy === user.id && (!activeAreaOf_(user.id) || b.clusterId === activeAreaOf_(user.id)); });
  } else if (user.role !== 'deputy_operations_manager' && !isCompanyWide_(user.role)) {
    rows = [];
  }
  // an approval cut short is still the deputy's: approving it again finishes it
  if (req.status) rows = rows.filter(function (b) { return b.status === req.status || (req.status === 'pending_deputy' && b.status === 'approving'); });
  rows.sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
  // the batch's own day is the day of its entries, like a handover's (2026-10-15): the Deputy
  // screen's date filter places it by handoffDate, the latest of its entry dates
  var eDate = Object.create(null);
  readSheet(SHEETS.ENTRIES).forEach(function (e) { if (e.date && !e.voided) eDate[e.id] = String(e.date).slice(0, 10); });
  rows.forEach(function (b) {
    var ds = {}; (b.entryIds || []).forEach(function (id) { if (eDate[id]) ds[eDate[id]] = 1; });
    b.entryDates = Object.keys(ds).sort();
    if (!b.handoffDate && b.entryDates.length) b.handoffDate = b.entryDates[b.entryDates.length - 1];
  });
  return { ok: true, batches: rows };
}

// The area-bulk dry-run preview (actionBulkSubmitAreaBatch_ with
// req.dryRun) computes a per-product VAT breakdown client-side from the
// CSV rows still sitting in memory — but that detail is gone the moment
// the batch is actually submitted, since area_bulk_batches only stores the
// aggregate breakdown/perLocation, not a per-product one. This re-derives
// the same product-level detail after the fact, straight from the batch's
// own entries (batchId ties every daily_entries row back to it), so the
// area manager and the Deputy can both check product/qty/subtotal/VAT for
// an already-submitted batch, not just during the upload moment. Same
// access rule as actionListAreaBulkBatches_: the uploading cluster manager,
// or Deputy/company-wide roles — never a stranger's batch.
function actionAreaBulkBatchDetail_(req, user) {
  var batch = getById_(SHEETS.AREA_BULK_BATCHES, req.id);
  if (!batch) return { ok: false, error: 'not_found' };
  if (user.role === 'cluster_manager') {
    if (batch.uploadedBy !== user.id) return { ok: false, error: 'forbidden' };
    if (activeAreaOf_(user.id) && batch.clusterId !== activeAreaOf_(user.id)) return { ok: false, error: 'other_area' };
  } else if (user.role !== 'deputy_operations_manager' && !isCompanyWide_(user.role)) {
    return { ok: false, error: 'forbidden' };
  }

  // the current version's lines: a corrected batch keeps its rejected lines under the same batchId
  var mine = Object.create(null);
  (batch.entryIds || []).forEach(function (id) { mine[id] = true; });
  var entries = readSheet(SHEETS.ENTRIES).filter(function (e) { return e.batchId === batch.id && mine[e.id]; });
  var products = readSheet(SHEETS.PRODUCTS);
  var productById = Object.create(null);
  products.forEach(function (p) { productById[p.id] = p; });

  var vatHist = vatHistory_();
  var byProductMap = Object.create(null);
  entries.forEach(function (e) {
    var key = e.productId || '__unspecified__';
    if (!byProductMap[key]) byProductMap[key] = { productId: e.productId || null, qty: 0, subtotal: 0, base: 0 };
    // the line's sales: credit is inside the typed figure; a line that is only a credit or a
    // delivery fee keeps its own amount
    var sub = entrySalesTotal_(e) || Number(e.creditSales || 0) + Number(e.deliveryFeeBankAmount || 0);
    byProductMap[key].subtotal += sub;
    byProductMap[key].base += sub / (1 + entryVatRate_(e, vatHist));
    byProductMap[key].qty += Number(e.qty || 0);
  });
  var byProduct = Object.keys(byProductMap).map(function (key) {
    var bucket = byProductMap[key];
    var p = bucket.productId ? productById[bucket.productId] : null;
    var base = bucket.base;
    var vat = bucket.subtotal - bucket.base;
    return {
      productId: bucket.productId, name: p ? p.name : null, type: p ? p.type : null,
      qty: bucket.qty, subtotal: bucket.subtotal, base: base, vat: vat
    };
  }).sort(function (a, b) { return b.subtotal - a.subtotal; });

  return { ok: true, batch: batch, byProduct: byProduct };
}

// Hand-builds a cluster_to_collector-shaped handoff directly rather than
// routing the Deputy's decision through actionConfirmHandoff_/dispute — see
// CLAUDE.md for the full reasoning. Short version: confirmHandoff_ exists to
// capture a *received-cash* variance (shortfall/originalAmount), and the
// Deputy isn't receiving cash here, they're approving whether the uploaded
// *data* is accurate before any cash claim exists; forcing this through that
// machinery would permanently no-op the shortfall path for every bulk batch.
function actionDeputyApproveBatch_(req, user) {
  if (!can_(user, 'deputy_approve')) return { ok: false, error: 'forbidden' };
  var batch = getById_(SHEETS.AREA_BULK_BATCHES, req.id);
  if (!batch) return { ok: false, error: 'not_found' };
  // 'approving' is a run that stopped half-way (a timeout on a big batch):
  // approving again finishes it without writing anything twice
  if (batch.status !== 'pending_deputy' && batch.status !== 'approving') return { ok: false, error: 'not_pending' };
  // Structurally near-impossible today (a user holds exactly one role), but
  // checked explicitly anyway — a self-check is never implied by the role
  // requirement alone (see CLAUDE.md Trap #3).
  if (batch.uploadedBy === user.id) return { ok: false, error: 'conflict_of_interest' };

  var cluster = getById_(SHEETS.CLUSTERS, batch.clusterId);
  if (!cluster) return { ok: false, error: 'not_found' };

  // One handover per branch, each to that branch's own collector. A branch
  // whose day nets to nothing (banked directly, say) sends none: its entries
  // stay settled by this approval. Every branch is checked before anything
  // is written, so a branch without a collector stops the whole approval.
  // one read of the entries, not one per line (a big batch timed out here)
  var entryById = {};
  readSheet(SHEETS.ENTRIES).forEach(function (e) { entryById[e.id] = e; });
  var entryLoc = {};
  batch.entryIds.forEach(function (id) { var e = entryById[id]; if (e) entryLoc[id] = e.locationId; });
  var plans = [];
  for (var i = 0; i < (batch.perLocation || []).length; i++) {
    var pl = batch.perLocation[i];
    if (Number(pl.amount || 0) <= 0) continue;
    var collectorId = branchCollector_(pl.locationId);
    if (!collectorId) return { ok: false, error: 'no_collector', locationId: pl.locationId };
    if (collectorId === user.id || collectorId === batch.uploadedBy) return { ok: false, error: 'conflict_of_interest', locationId: pl.locationId };
    plans.push({ pl: pl, collectorId: collectorId, entryIds: batch.entryIds.filter(function (id) { return entryLoc[id] === pl.locationId; }) });
  }

  // mark the run first, so a timeout leaves 'approving', not 'pending_deputy'
  if (batch.status !== 'approving') { batch.status = 'approving'; batch.approvingSince = new Date().toISOString(); writeRow(SHEETS.AREA_BULK_BATCHES, batch); }
  var already = {};
  readSheet(SHEETS.HANDOFFS).forEach(function (h) { if (h.viaBulkBatch === batch.id && h.kind === 'cluster_to_collector') already[h.locationId] = h; });
  var handoffOfEntry = {};
  var dctxB = hoDateCtx_();
  var handoffs = plans.map(function (p) {
    if (already[p.pl.locationId]) {
      p.entryIds.forEach(function (id) { handoffOfEntry[id] = already[p.pl.locationId].id; });
      return already[p.pl.locationId];
    }
    var handoff = {
      id: Utilities.getUuid(),
      kind: 'cluster_to_collector',
      fromUserId: batch.uploadedBy,
      toUserId: p.collectorId,
      clusterId: cluster.id,
      locationId: p.pl.locationId,
      amount: p.pl.amount,
      breakdown: p.pl.breakdown,
      perLocation: [p.pl],
      sourceEntryIds: p.entryIds,
      sourceHandoffIds: [],
      consumedBy: null,
      status: 'pending',
      createdAt: new Date().toISOString(),
      viaBulkBatch: batch.id
    };
    try { hoStampDate_(dctxB, handoff, null, null, user); } catch (eD) {}
    writeRow(SHEETS.HANDOFFS, handoff);
    p.entryIds.forEach(function (id) { handoffOfEntry[id] = handoff.id; });
    return handoff;
  });
  var uploader = getById_(SHEETS.USERS, batch.uploadedBy) || user;
  var banked = {};
  readSheet(SHEETS.HANDOFFS).forEach(function (h) {
    if (h.kind === 'deposit' && h.direct && h.status !== 'voided') (h.sourceEntryIds || []).forEach(function (id) { banked[id] = true; });
  });
  batch.entryIds.forEach(function (id) {
    var e = entryById[id];
    if (!e) return;
    // an entry of a branch with nothing to hand over stays with the batch
    if (handoffOfEntry[id] && e.consumedBy !== handoffOfEntry[id]) { e.consumedBy = handoffOfEntry[id]; writeRow(SHEETS.ENTRIES, e); }
    // Cash the branch banked itself, reported through the upload: the
    // deposit record is created now, not at upload time, so a rejected
    // batch never leaves a deposit behind (and a resumed run never twice).
    if (Number(e.directDepositAmount || 0) > 0 && !banked[id]) recordDirectDeposit_(e, uploader);
  });

  batch.status = 'deputy_approved';
  batch.deputyActedBy = user.id;
  batch.deputyActedAt = new Date().toISOString();
  batch.resultHandoffIds = handoffs.map(function (h) { return h.id; });
  batch.resultHandoffId = handoffs.length ? handoffs[0].id : null;
  writeRow(SHEETS.AREA_BULK_BATCHES, batch);

  logAudit_('deputy_approve_batch', user.id, batch.id + ' -> ' + (batch.resultHandoffIds.join(',') || 'no cash to hand over'));
  handoffs.forEach(function (h) { notifyPending_(h); });
  nmBatchMail_(getById_(SHEETS.USERS, batch.uploadedBy), 'batch_approved', batch, { by: user.id });
  return { ok: true, batch: batch, handoff: handoffs[0] || null, handoffs: handoffs };
}

// Rejected entries are marked voided (not just released back to unconsumed)
// so a corrected re-upload can never double-count them — see CLAUDE.md for
// the double-counting gap this closes: a straight release would leave the
// old rejected rows floating in the unconsumed pool while the corrected
// resubmit creates a brand new set of entries for the same real-world cash.
function actionDeputyRejectBatch_(req, user) {
  if (!can_(user, 'deputy_approve')) return { ok: false, error: 'forbidden' };
  var batch = getById_(SHEETS.AREA_BULK_BATCHES, req.id);
  if (!batch) return { ok: false, error: 'not_found' };
  if (batch.status !== 'pending_deputy') return { ok: false, error: 'not_pending' };
  if (batch.uploadedBy === user.id) return { ok: false, error: 'conflict_of_interest' };

  var bIds = Object.create(null), bAt = new Date().toISOString(), bWhy = String(req.note || '').trim().slice(0, 1000);
  batch.entryIds.forEach(function (id) { bIds[id] = 1; });
  var bRows = readSheet(SHEETS.ENTRIES).filter(function (e) { return bIds[e.id]; });
  bRows.forEach(function (e) { e.voided = true; e.consumedBy = null; e.voidedAt = bAt; e.voidedBy = user.id; e.voidReason = bWhy; e.voidedWithBatch = batch.id; });
  writeRows_(SHEETS.ENTRIES, bRows); missingTouch_(bRows);

  batch.status = 'deputy_rejected';
  batch.rejectionNote = req.note || '';
  batch.deputyActedBy = user.id;
  batch.deputyActedAt = new Date().toISOString();
  writeRow(SHEETS.AREA_BULK_BATCHES, batch);

  logAudit_('deputy_reject_batch', user.id, batch.id);
  notifyAreaBatchRejected_(batch);
  return { ok: true, batch: batch };
}

function notifyDeputyPendingBatch_(batch) {
  readSheet(SHEETS.USERS).filter(function (u) {
    return (can_(u, 'deputy_approve') || u.role === 'finance') && nmReach_(u) && u.id !== batch.uploadedBy;
  }).forEach(function (u) { nmBatchMail_(u, 'batch_pending', batch, { open: 'deputy_batch' }); });
}

function notifyAreaBatchRejected_(batch) {
  nmBatchMail_(getById_(SHEETS.USERS, batch.uploadedBy), 'batch_rejected', batch, { by: batch.deputyActedBy, open: 'batch_rejected' });
}

// No one — not even an admin — may confirm or dispute a handoff they
// themselves submitted. That is the exact conflict of interest this chain
// exists to prevent: the same person declaring an amount AND approving its
// receipt. An admin may still act on behalf of an unavailable receiver
// (toUserId check is relaxed for admin below), but never on their own
// submission.
// Confirming asks the receiver how much cash actually changed hands, not
// just "yes/no" — cash handoffs routinely arrive short. A shortfall does
// NOT block the chain waiting on admin review: the receiver accepts what
// they actually got right now (h.amount becomes the real received figure
// immediately, so everything downstream — the next batch up the chain, the
// eventual deposit — moves real cash, never the original overstated claim),
// and every level above this handoff (the cluster manager and collector for
// this cluster, plus admin/finance) is emailed immediately so a shortfall
// is never quietly absorbed at one level and hidden from the rest of the
// chain. The original declared amount and the shortfall stay on the record
// (originalAmount/shortfall) for audit. The separate "dispute" action still
// exists for a receiver who wants to flag something (e.g. suspected fraud,
// refuses to accept it at all) rather than simply accept a shortfall.
// A collector receives several requests at once (2026-11-07, the owner: "receive all amounts one time when the money
// relates to many requests; aggregate by the branch"). Every request is checked first, then each is confirmed as
// received in full, the same as one by one; one that cannot be received stops the whole lot and nothing is written.
// A different amount is still received request by request.
// What a sender still owes on a branch from earlier receipts of the same kind: shortfalls (+) less what was
// received over (-) on confirmed handovers, never below zero. A later receipt may make it up, never exceed it.
function runningShortOf_(h) {
  var sum = 0;
  readSheet(SHEETS.HANDOFFS).forEach(function (x) {
    if (!x || x.id === h.id || x.kind !== h.kind || x.status !== 'confirmed') return;
    if ((x.fromUserId || '') !== (h.fromUserId || '') || (x.locationId || '') !== (h.locationId || '')) return;
    sum += Number(x.shortfall || 0);
  });
  return Math.max(0, Math.round(sum * 100) / 100);
}
function actionConfirmHandoffMany_(req, user) {
  var ids = Array.isArray(req.ids) ? req.ids.map(String) : [];
  if (!ids.length || ids.length > 50) return { ok: false, error: 'invalid_input' };
  if (blindReceipt_()) return { ok: false, error: 'blind_one_by_one' };
  var seen = Object.create(null);
  for (var i = 0; i < ids.length; i++) {
    if (seen[ids[i]]) return { ok: false, error: 'invalid_input' }; seen[ids[i]] = 1;
    var h = getById_(SHEETS.HANDOFFS, ids[i]);
    var err = !h ? 'not_found' : h.status !== 'pending' ? 'not_pending' : (h.fromUserId === user.id || h.createdBy === user.id) ? 'conflict_of_interest'
      : h.toUserId !== user.id ? 'receiver_only' : !inActiveArea_(user, h) ? 'other_area'
      : h.diffRequest ? 'diff_waiting' // checked here too, or the requests before it were confirmed and the batch failed half-way
      : !(isFinite(Number(h.amount)) && Number(h.amount) >= 0) ? 'invalid_amount'
      : (req.amounts && req.amounts[ids[i]] != null && Math.abs(Number(req.amounts[ids[i]]) - Number(h.amount)) > 0.005) ? 'amount_changed' : null;
    if (err) return { ok: false, error: err, id: ids[i], existingTxNo: h ? (h.txNo || '') : '' };
  }
  var done = [], total = 0;
  for (var j = 0; j < ids.length; j++) {
    var r = actionConfirmHandoff_({ id: ids[j] }, user);
    if (!r.ok) return { ok: false, error: r.error, id: ids[j], confirmed: done.length, handoffs: done };
    done.push(r.handoff); total += Number(r.handoff.amount || 0);
  }
  return { ok: true, confirmed: done.length, total: Math.round(total * 100) / 100, handoffs: done };
}
function actionConfirmHandoff_(req, user) {
  var h = getById_(SHEETS.HANDOFFS, req.id);
  if (!h) return { ok: false, error: 'not_found' };
  if (h.status !== 'pending') return { ok: false, error: 'not_pending' };
  if (h.fromUserId === user.id || h.createdBy === user.id) return { ok: false, error: 'conflict_of_interest' };
  // Only the person the cash was handed to can say it arrived — nobody, an
  // admin included, confirms a receipt on someone else's behalf.
  if (h.toUserId !== user.id) return { ok: false, error: 'receiver_only' };
  if (!inActiveArea_(user, h)) return { ok: false, error: 'other_area' };

  if (h.diffRequest && !RECEIPT_APPROVING_) return { ok: false, error: 'diff_waiting' };
  var declared = Number(h.amount);
  var noCount = req.receivedAmount === undefined || req.receivedAmount === null || req.receivedAmount === '';
  // blind counting: the receiver must say what he counted; he never saw the declared figure
  if (noCount && blindReceipt_()) return { ok: false, error: 'count_required' };
  var received = noCount ? declared : Number(req.receivedAmount);
  if (!isFinite(received) || received < 0) return { ok: false, error: 'invalid_amount' };
  // nothing received is not a receipt: report a problem instead (2026-10-15)
  if (declared > 0 && received <= 0.004) return { ok: false, error: 'received_zero' };
  // never more than is owed (2026-12-07, the owner): a receipt may go above this request only by what the same
  // sender still owes on this branch from earlier short receipts (part taken today, the rest the next day);
  // anything beyond that would swell the running remaining, so it is refused
  if (received > declared + 0.005) {
    var owed = runningShortOf_(h), room = Math.round((declared + owed) * 100) / 100;
    if (received > room + 0.005) return { ok: false, error: 'received_over', declared: blindReceipt_() ? undefined : declared, owedBefore: owed, maxReceipt: room };
  }
  var shortfall = Math.round((declared - received) * 100) / 100;
  // any difference needs its reason (Odoo and Loginext ask the same); above the limit it waits for admin or finance
  var diffReason = String(req.diffReason || ''), diffNote = String(req.diffNote || '').trim().slice(0, 300);
  if (Math.abs(shortfall) > 0.01) {
    if (DIFF_REASONS_.indexOf(diffReason) < 0) return { ok: false, error: 'diff_reason_required', declared: blindReceipt_() ? undefined : declared };
    if (diffReason === 'other' && !diffNote) return { ok: false, error: 'diff_note_required' };
    var dLimit = receiptDiffLimit_();
    if (dLimit > 0 && Math.abs(shortfall) > dLimit + 0.005 && !RECEIPT_APPROVING_) {
      h.diffRequest = { received: received, shortfall: shortfall, reason: diffReason, note: diffNote, by: user.id, at: new Date().toISOString(), limit: dLimit };
      writeRow(SHEETS.HANDOFFS, h);
      logAudit_('receipt_diff_requested', user.id, h.id + ' ' + received + ' (' + shortfall + ') ' + diffReason);
      var toldD = {}; toldD[h.fromUserId] = 1; toldD[h.toUserId] = 1;
      try { readSheet(SHEETS.USERS).forEach(function (a) { if (a.active !== false && (a.role === 'admin' || a.role === 'finance') && !toldD[a.id]) { toldD[a.id] = 1; var hm = {}; safeOwnKeys_(h).forEach(function (k) { hm[k] = h[k]; }); hm.originalAmount = declared; hm.amount = received; hm.shortfall = shortfall; nmHandoffMail_(a, shortfall > 0 ? 'shortfall' : 'overage', hm, { open: 'diff_approve' }); } }); } catch (eM) { console.error('diff mail ' + eM); }
      return { ok: true, waitingApproval: true, handoff: blindFor_(h, user) };
    }
    h.diffReason = diffReason; if (diffNote) h.diffNote = diffNote;
  }

  h.receivedAmount = received;
  h.status = 'confirmed';
  h.confirmedAt = new Date().toISOString();
  h.confirmedBy = user.id;

  var hasVariance = Math.abs(shortfall) > 0.01;
  if (hasVariance) {
    h.originalAmount = declared;
    h.amount = received;
    h.shortfall = shortfall;
    h.breakdown = receivedBreakdown_(h.breakdown, received, shortfall);
  }

  // Four-eyes on large amounts — never blocks the chain (the receiver's
  // confirmation still lands immediately, same non-blocking philosophy as
  // a shortfall), just flags it for a second admin/finance sign-off and
  // escalates the same way a shortfall does. Threshold 0 = feature off.
  var threshold = secondApprovalThreshold_();
  var needsSecondApproval = threshold > 0 && received >= threshold;
  if (needsSecondApproval) {
    h.requiresSecondApproval = true;
    h.secondApprovalThresholdAtTime = threshold;
  }

  if (h.diffRequest) { h.diffApprovedBy = RECEIPT_APPROVING_; h.diffApprovedAt = new Date().toISOString(); delete h.diffRequest; }
  writeRow(SHEETS.HANDOFFS, h);
  logAudit_(hasVariance ? 'confirm_partial' : 'confirm_handoff', user.id, h.id);
  nmHandoffMail_(getById_(SHEETS.USERS, h.fromUserId), !hasVariance ? 'confirmed' : shortfall > 0 ? 'confirmed_short' : 'confirmed_over', h);
  var told = {}; told[h.fromUserId] = 1; told[h.toUserId] = 1;
  if (hasVariance) escalateShortfall_(h, told);
  if (needsSecondApproval) escalateLargeAmount_(h, told);
  return { ok: true, handoff: h };
}

// Same recipient set as escalateShortfall_/escalateStaleHandoff_ — the
// cluster's manager and collector are exactly the people who need to know a
// large amount just moved through their cluster, not just admin/finance.
function escalateLargeAmount_(handoff, skip) {
  var recipients = {};
  function add(u) { if (nmReach_(u)) recipients[u.id] = u; }

  if (handoff.clusterId) {
    var cluster = getById_(SHEETS.CLUSTERS, handoff.clusterId);
    if (cluster) add(getById_(SHEETS.USERS, cluster.clusterManagerUserId));
  }
  add(getById_(SHEETS.USERS, collectorForHandoff_(handoff)));
  readSheet(SHEETS.USERS)
    .filter(function (u) { return (u.role === 'admin' || u.role === 'finance') && nmReach_(u); })
    .forEach(add);

  var limit = handoff.secondApprovalThresholdAtTime || secondApprovalThreshold_();
  Object.keys(recipients).forEach(function (id) {
    if (skip && skip[id]) return;
    var u = recipients[id], signs = u.role === 'admin' || u.role === 'finance';
    // only admin and finance give the second sign-off; the others are told, not asked
    nmHandoffMail_(u, signs ? 'large' : 'large_info', handoff, { limit: limit, open: signs ? 'second_approval' : 'view' });
  });
}

// ---------- The deputy's check on the area manager -> collector handover ----------
// Who checks an area manager's request (2026-10-07): the Deputy Operations Manager
// or the Operations Manager, whichever acts first; an admin stands in. Never a party
// to the handover (deputyHandoffGuard_).
var AREA_APPROVER_ROLES_ = ['deputy_operations_manager', 'operations_manager'];
// who beside the admin checks the requests is the admin's table since 2026-12-11 (deputy_validate, Admin.gs);
// AREA_APPROVER_ROLES_ is its default
function isAreaApprover_(u) { return !!u && u.role !== 'admin' && can_(u, 'deputy_validate'); }
// the area batches the same way (deputy_approve); the admin stands in while nobody else may
function isBatchApprover_(u) { return !!u && u.role !== 'admin' && can_(u, 'deputy_approve'); }
function requireDeputy_(user) {
  if (!can_(user, 'deputy_validate')) throw new Error('forbidden');
}
function deputyHandoffGuard_(h, user) {
  if (!h) return 'not_found';
  if (h.kind !== 'cluster_to_collector') return 'invalid_kind';
  if (h.status !== 'pending_deputy') return 'not_pending';
  // nobody validates a handover they are part of
  if (h.fromUserId === user.id || h.toUserId === user.id || h.createdBy === user.id) return 'conflict_of_interest';
  return null;
}
// The WhatsApp message to the collector once his request is approved. With the
// company's WhatsApp Business account set (Settings: WA_TOKEN, WA_PHONE_ID,
// WA_TEMPLATE in script properties) the server sends it itself, as the approved
// template {{1}} name, {{2}} number, {{3}} amount, {{4}} branch, {{5}} link.
// Without it, the deputy's screen offers it as one tap (wa.me) with the same text.
// Sending never fails the approval.
function waConfig_() {
  var p = scriptProps_();
  return { token: p.WA_TOKEN || '', phoneId: p.WA_PHONE_ID || '', template: p.WA_TEMPLATE || '', lang: p.WA_LANG || 'ar' };
}
function actionAdminSetWhatsApp_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var d = req.data || {};
  // write-only values: a blank box keeps what is saved (WA_TOKEN, WA_APP_SECRET are never sent back)
  [['token', 'WA_TOKEN'], ['phoneId', 'WA_PHONE_ID'], ['template', 'WA_TEMPLATE'], ['lang', 'WA_LANG'], ['appSecret', 'WA_APP_SECRET'], ['notice', 'WA_NOTICE_TEMPLATE'], ['aiKey', 'WA_AI_KEY'], ['sttKey', 'WA_STT_KEY']].forEach(function (k) {
    if (d[k[0]] != null && String(d[k[0]]).trim() !== '') setScriptProp_(k[1], String(d[k[0]]).trim().slice(0, 1000));
  });
  // who gets alerts on WhatsApp (2026-12-06): known roles only, or '*' for everyone with a phone
  var rolesChanged = false;
  if (Array.isArray(d.roles)) {
    var roles = d.roles.map(function (r) { return String(r); }).filter(function (r) { return r === '*' || validRole_(r); });
    setScriptProp_('WA_NOTICE_ROLES', roles.join(',') || 'none'); rolesChanged = true;
  }
  var botChanged = typeof d.bot === 'boolean';
  if (botChanged) setScriptProp_('WA_BOT', d.bot ? 'on' : 'off');
  // daily report, morning reminder, pairing (2026-12-07): switches, template names, who gets them
  var dailyChanged = false;
  [['report', 'WA_REPORT'], ['remind', 'WA_REMIND'], ['pairing', 'WA_PAIRING'], ['ai', 'WA_AI']].forEach(function (k) {
    if (typeof d[k[0]] === 'boolean') { setScriptProp_(k[1], d[k[0]] ? 'on' : 'off'); dailyChanged = true; }
  });
  [['reportTpl', 'WA_REPORT_TEMPLATE'], ['remindTpl', 'WA_REMIND_TEMPLATE']].forEach(function (k) {
    if (d[k[0]] != null && /^[a-z0-9_]{1,512}$/.test(String(d[k[0]]).trim())) { setScriptProp_(k[1], String(d[k[0]]).trim()); dailyChanged = true; }
  });
  if (Array.isArray(d.reportRoles)) {
    var rr = d.reportRoles.map(function (r) { return String(r); }).filter(function (r) { return r === '*' || validRole_(r); });
    setScriptProp_('WA_REPORT_ROLES', rr.join(',') || 'none'); dailyChanged = true;
  }
  if (d.clear === true) ['WA_TOKEN', 'WA_PHONE_ID', 'WA_TEMPLATE', 'WA_APP_SECRET', 'WA_AI_KEY', 'WA_STT_KEY'].forEach(function (k) { setScriptProp_(k, ''); });
  var changed = d.clear === true || rolesChanged || botChanged || dailyChanged || ['token', 'phoneId', 'template', 'lang', 'appSecret', 'notice', 'aiKey', 'sttKey'].some(function (k) { return d[k] != null && String(d[k]).trim() !== ''; });
  if (changed) logAudit_('admin_set_whatsapp', user.id, d.clear === true ? 'cleared' : 'set');
  return waAdminView_();
}
function waNotifyCollector_(h) {
  try {
    var col = getById_(SHEETS.USERS, h.toUserId);
    if (!col) return null;
    var loc = h.locationId ? getById_(SHEETS.LOCATIONS, h.locationId) : null;
    var branch = loc ? (loc.city ? loc.city + ' - ' : '') + loc.name : '';
    var amount = blindReceipt_() ? '—' : nmMoney_(h.amount), link = nmLink_('confirm_receipt', h.id), no = h.txNo || '';
    // Arabic right to left: every line starts with a right-to-left mark and every
    // Latin value (number, amount, link) is isolated, so WhatsApp never flips the line
    var R = '\u200F', L = function (v) { return '\u2066' + v + '\u2069'; };
    var sender = getById_(SHEETS.USERS, h.fromUserId), area = h.clusterId ? getById_(SHEETS.CLUSTERS, h.clusterId) : (loc && loc.clusterId ? getById_(SHEETS.CLUSTERS, loc.clusterId) : null);
    var store = loc ? storeOfLocation_(loc.id) : null, bm = store && store.storeManagerUserId ? getById_(SHEETS.USERS, store.storeManagerUserId) : null;
    var dep = h.deputyValidatedBy ? getById_(SHEETS.USERS, h.deputyValidatedBy) : null;
    var day = ''; try { day = Utilities.formatDate(new Date(h.createdAt), 'Asia/Riyadh', 'dd/MM/yyyy'); } catch (de) {}
    function chat(u) { return u && u.phone ? L('wa.me/' + u.phone) : null; }
    var text = [
      R + '*شركة الناقل الأفضل للغاز*',
      R + (h.kind === 'collector_to_collector' ? '*تحويل نقدية من محصل بانتظار استلامك*' : '*طلب تحصيل بانتظار استلامك*'),
      '',
      R + 'السلام عليكم ورحمة الله، ' + col.name,
      R + (h.kind === 'collector_to_collector' ? 'حوّل إليك المحصل ' + (sender ? sender.name : '') + ' المبلغ التالي، ونرجو منك استلامه:' : 'اعتمد نائب مدير العمليات طلب التحصيل التالي، ونرجو منك استلامه:'),
      '',
      R + '🔢 رقم المعاملة: ' + L(no || '-'),
      day ? R + '📅 التاريخ: ' + L(day) : null,
      R + '🏪 الفرع: ' + (branch || '-'),
      area ? R + '📍 المنطقة: ' + area.name : null,
      bm ? R + '👤 مدير الفرع: ' + bm.name : null,
      chat(bm) ? R + '📞 واتساب مدير الفرع: ' + chat(bm) : null,
      sender ? R + (h.kind === 'collector_to_collector' ? '👤 المرسل (المحصل): ' : '👤 المرسل (مدير المنطقة): ') + sender.name : null,
      chat(sender) ? R + (h.kind === 'collector_to_collector' ? '📞 واتساب المحصل المرسل: ' : '📞 واتساب مدير المنطقة: ') + chat(sender) : null,
      dep ? R + '✅ اعتمده: ' + dep.name : null,
      '',
      R + '💰 *المبلغ المطلوب استلامه: ' + L(amount) + ' ريال*',
      '',
      R + 'عُدّ المبلغ عند الاستلام، ثم أكّده من الرابط:',
      link,
      '',
      R + 'مع التحية،',
      R + 'إدارة تحصيل النقدية'
    ].filter(function (x) { return x !== null; }).join('\n');
    var out = { phone: col.phone || null, name: col.name, text: text, sent: false };
    var cfg = waConfig_();
    if (col.phone && cfg.token && cfg.phoneId && cfg.template && !waOptedOut_(col.id)) {
      var res;
      try { res = UrlFetchApp.fetch('https://graph.facebook.com/v21.0/' + encodeURIComponent(cfg.phoneId) + '/messages', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { Authorization: 'Bearer ' + cfg.token },
        payload: JSON.stringify({ messaging_product: 'whatsapp', to: col.phone, type: 'template',
          template: { name: cfg.template, language: { code: cfg.lang },
            components: [{ type: 'body', parameters: [col.name, no, amount, branch || '-', link].map(function (v) { return { type: 'text', text: String(v) }; }) }] } })
      }); } catch (fe) { logAudit_('whatsapp_failed', 'system', h.id + ' fetch'); return out; }
      out.sent = res.getResponseCode() >= 200 && res.getResponseCode() < 300;
      logAudit_(out.sent ? 'whatsapp_sent' : 'whatsapp_failed', 'system', h.id + (out.sent ? '' : ' ' + res.getResponseCode()));
    }
    return out;
  } catch (e) { return null; }
}
function actionDeputyValidateHandoff_(req, user) {
  requireDeputy_(user);
  var h = getById_(SHEETS.HANDOFFS, req.id);
  var err = deputyHandoffGuard_(h, user);
  if (err) return { ok: false, error: err };
  h.status = 'pending';
  h.deputyValidatedBy = user.id;
  h.deputyValidatedAt = new Date().toISOString();
  h.deputyNote = String(req.note || '').trim();
  writeRow(SHEETS.HANDOFFS, h);
  logAudit_('deputy_validate_handoff', user.id, h.id);
  notifyPending_(h);
  nmHandoffMail_(getById_(SHEETS.USERS, h.fromUserId), 'validated', h, { by: user.id });
  return { ok: true, handoff: h };
}
// Several requests approved in one click (the owner, 2026-10-31). Each goes through the same guard
// as one approved alone, so a request of which the approver is a party, or one already acted on,
// is left as it is and reported; the others go through.
var DEPUTY_MANY_MAX_ = 30;
function actionDeputyValidateMany_(req, user) {
  requireDeputy_(user);
  var seen = Object.create(null), ids = (Array.isArray(req.ids) ? req.ids : []).filter(function (id) {
    if (typeof id !== 'string' || !id || seen[id]) return false;
    seen[id] = 1; return true;
  });
  if (!ids.length) return { ok: false, error: 'invalid_input' };
  // the screen sends a long selection in parts, each with its own lock
  if (ids.length > DEPUTY_MANY_MAX_) return { ok: false, error: 'too_many_rows' };
  var byId = Object.create(null), rows = [], again = [], results = [], at = new Date().toISOString();
  // the screen's own reference for this part, the same when it asks again after a lost reply
  var bref = typeof req.ref === 'string' ? req.ref.slice(0, 64) : '';
  readSheet(SHEETS.HANDOFFS).forEach(function (h) { byId[h.id] = h; });
  ids.forEach(function (id) {
    var h = byId[id] || null, err = deputyHandoffGuard_(h, user);
    // a reply that never arrived: this very part already approved it, and it is still approved
    if (err === 'not_pending' && bref && h.deputyBulkRef === bref && h.deputyValidatedBy === user.id && ['returned', 'rejected', 'voided'].indexOf(h.status) < 0) { again.push(h); results.push({ id: id, ok: true, txNo: h.txNo || '', already: true }); return; }
    if (err) { results.push({ id: id, ok: false, error: err, txNo: h ? h.txNo || '' : '' }); return; }
    h.status = 'pending'; h.deputyValidatedBy = user.id; h.deputyValidatedAt = at; h.deputyNote = ''; h.deputyBulk = true; h.deputyBulkRef = bref || null;
    rows.push(h); results.push({ id: id, ok: true, txNo: h.txNo || '' });
  });
  writeRows_(SHEETS.HANDOFFS, rows);
  // every approval is on the audit trail before anyone is told, and a mail that fails undoes nothing
  costAppendMany_(SHEETS.AUDIT, rows.map(function (h) { return { action: 'deputy_validate_handoff', userId: user.id, detail: h.id + ' (selected)', at: at }; }));
  afterCashLock_(function () {
    rows.forEach(function (h) {
      try { notifyPending_(h); } catch (e) { console.error('notify: ' + e); }
      nmHandoffMail_(getById_(SHEETS.USERS, h.fromUserId), 'validated', h, { by: user.id });
    });
  });
  var okN = results.filter(function (x) { return x.ok; }).length;
  // WhatsApp for every approved one, those of a part asked again included (mail went the first time)
  return { ok: true, approved: okN, failed: results.length - okN, results: results, handoffs: rows.concat(again) };
}
function actionDeputyReturnHandoff_(req, user) {
  requireDeputy_(user);
  var reason = String(req.reason || '').trim();
  if (!reason) return { ok: false, error: 'reason_required' };
  var h = getById_(SHEETS.HANDOFFS, req.id);
  var err = deputyHandoffGuard_(h, user);
  if (err) return { ok: false, error: err };
  // the branch handovers go back to the area manager's held cash, to be
  // corrected and sent again; first, so a return cut short mends itself (healLinks_)
  releaseConsumed_(h);
  h.status = 'returned';
  h.deputyReturnedBy = user.id;
  h.deputyReturnedAt = new Date().toISOString();
  h.returnReason = reason;
  writeRow(SHEETS.HANDOFFS, h);
  logAudit_('deputy_return_handoff', user.id, h.id);
  nmHandoffMail_(getById_(SHEETS.USERS, h.fromUserId), 'returned', h, { by: user.id, reason: reason, open: 'returned_fix' });
  return { ok: true, handoff: h };
}
function notifyDeputyPendingHandoff_(h) {
  readSheet(SHEETS.USERS).filter(function (u) {
    return nmReach_(u) && (isAreaApprover_(u) || u.role === 'admin') && u.id !== h.fromUserId && u.id !== h.toUserId;
  }).forEach(function (u) { nmHandoffMail_(u, h.resubmitOf ? 'deputy_validate_rev' : 'deputy_validate', h, { open: 'deputy_validate' }); });
}

// ---------- Correcting a receipt recorded wrong (2026-10-15) ----------
// A collector confirmed requests as received with 0 although the cash had reached him (the
// user confirmed it). Nothing is deleted: the admin, never a party to the request, gives the
// amount actually received and a reason. The request keeps its first figures in
// receiptCorrections, its shortfall and breakdown follow the new amount, and the change is
// audited. If a deposit already holds it, the deposit stays what the bank received: the request
// leaves that deposit and is cash the collector still holds, to be banked (or matched) again.
// A deposit already matched to the bank statement, or a request passed on to another
// collector, refuses (receipt_passed_on).
function actionAdminCorrectReceipt_(req, user) {
  requireAdmin_(user);
  var h = getById_(SHEETS.HANDOFFS, req.id);
  if (!h) return { ok: false, error: 'not_found' };
  if (h.kind !== 'cluster_to_collector' && h.kind !== 'collector_to_collector') return { ok: false, error: 'invalid_kind' };
  if (h.status !== 'confirmed') return { ok: false, error: 'not_confirmed' };
  if (h.fromUserId === user.id || h.toUserId === user.id || h.confirmedBy === user.id || h.createdBy === user.id) return { ok: false, error: 'conflict_of_interest' };
  var reason = String(req.reason || '').trim();
  if (!reason || reason.length > 1000) return { ok: false, error: 'note_required' };
  var declared = h.originalAmount != null ? Number(h.originalAmount) : Number(h.amount || 0);
  var now = Number(h.amount || 0);
  var to = Number(req.receivedAmount);
  if (!isFinite(to) || to <= 0.004) return { ok: false, error: 'received_zero' };
  if (to > declared + 0.004) return { ok: false, error: 'invalid_amount' };
  if (Math.abs(to - now) < 0.005) return { ok: false, error: 'nothing_to_change' };
  var dep = h.consumedBy ? getById_(SHEETS.HANDOFFS, h.consumedBy) : null;
  if (dep && (dep.kind !== 'deposit' || dep.reconciled)) return { ok: false, error: 'receipt_passed_on' };
  // What the deposit banked beyond its other requests is this request's room in it (2026-10-30).
  // It stays in the deposit when the room covers the new figure; with no room it leaves, as cash
  // the collector still holds. Part of it banked would count that part twice: refused.
  var room = 0, stays = false;
  if (dep) {
    // what the deposit covered of its requests: a deposit that used credit (bank got less) or left credit (bank got
    // more) keeps that credit apart in overDeposit, so the room is its requests' amount, never its bank amount
    // (2026-12-10: with the bank amount, a request banked partly with credit could not be corrected down, and a
    // collector's leftover credit could be spent a second time as room for a correction up)
    room = dep.overDeposit && dep.overDeposit.heldAmount != null ? Number(dep.overDeposit.heldAmount) : Number(dep.amount || 0);
    (dep.sourceHandoffIds || []).forEach(function (id) { if (id === h.id) return; var o = getById_(SHEETS.HANDOFFS, id); if (o) room -= Number(o.amount || 0); });
    // what left the deposit earlier stays banked under it
    (dep.correctedOut || []).forEach(function (c) {
      var o = getById_(SHEETS.HANDOFFS, c.handoffId);
      var first = ((o && o.receiptCorrections) || []).filter(function (x) { return x.depositId === dep.id; })[0];
      if (first) room -= Number(first.fromAmount || 0);
    });
    room = Math.round(room * 100) / 100;
    stays = room >= to - 0.005;
    if (!stays && room > 0.005) return { ok: false, error: 'receipt_part_banked', banked: room };
  }
  var delta = Math.round((to - now) * 100) / 100;
  // the declared amount stays on record, so every reader scales what this hop carried (2026-10-15)
  if (h.originalAmount == null) h.originalAmount = declared;
  (h.receiptCorrections = h.receiptCorrections || []).push({ at: new Date().toISOString(), by: user.id, reason: reason, fromAmount: now, toAmount: to, depositId: dep ? dep.id : null });
  h.amount = to; h.receivedAmount = to;
  h.shortfall = Math.round((declared - to) * 100) / 100;
  if (h.breakdown) h.breakdown = Object.assign({}, h.breakdown, { netCashOwed: to, shortfall: Math.round((Number(h.breakdown.shortfall || 0) - delta) * 100) / 100 });
  if (dep && !stays) {
    dep.sourceHandoffIds = (dep.sourceHandoffIds || []).filter(function (id) { return id !== h.id; });
    (dep.correctedOut = dep.correctedOut || []).push({ handoffId: h.id, at: new Date().toISOString(), by: user.id });
    writeRow(SHEETS.HANDOFFS, dep);
    h.consumedBy = null; h.leftDepositId = dep.id;
  } else if (dep) {
    // banked more than the request now says: on the deposit for Finance to see
    dep.overBanked = Math.round((room - to) * 100) / 100;
    writeRow(SHEETS.HANDOFFS, dep);
  }
  writeRow(SHEETS.HANDOFFS, h);
  logAudit_('receipt_corrected', user.id, h.id + ' ' + now + ' -> ' + to + (dep ? (stays ? ' (stays in ' : ' (left ') + (dep.txNo || dep.id) + ')' : '') + ': ' + reason);
  return { ok: true, handoff: h, depositId: dep && !stays ? dep.id : null };
}
// Admin or finance decides a receipt whose difference is over the limit (2026-12-06). Approve lands it exactly
// as the receiver typed it (confirmedBy stays the receiver, the approver is kept); reject sends it back to be
// counted again. Nobody decides a handover they are a party to.
var RECEIPT_APPROVING_ = null;
function actionApproveReceiptDiff_(req, user) {
  requireAdminOrFinance_(user);
  var h = getById_(SHEETS.HANDOFFS, req.id);
  if (!h) return { ok: false, error: 'not_found' };
  if (h.status !== 'pending' || !h.diffRequest) return { ok: false, error: 'not_waiting' };
  if (h.fromUserId === user.id || h.toUserId === user.id || h.createdBy === user.id) return { ok: false, error: 'conflict_of_interest' };
  var dr = h.diffRequest;
  if (req.approve !== true) {
    var why = String(req.note || '').trim().slice(0, 300);
    if (!why) return { ok: false, error: 'reason_required' };
    var hist = Array.isArray(h.diffRejected) ? h.diffRejected.slice() : [];
    hist.push({ received: dr.received, reason: dr.reason, note: dr.note, by: dr.by, at: dr.at, rejectedBy: user.id, rejectedAt: new Date().toISOString(), why: why });
    h.diffRejected = hist; delete h.diffRequest;
    writeRow(SHEETS.HANDOFFS, h);
    logAudit_('receipt_diff_rejected', user.id, h.id + ' ' + why);
    try { nmHandoffMail_(getById_(SHEETS.USERS, h.toUserId), 'confirm_receipt', h, { open: 'confirm_receipt' }); } catch (eM) {}
    return { ok: true, rejected: true, handoff: h };
  }
  var receiver = getById_(SHEETS.USERS, h.toUserId);
  if (!receiver) return { ok: false, error: 'not_found' };
  RECEIPT_APPROVING_ = user.id;
  try {
    var r = actionConfirmHandoff_({ id: h.id, receivedAmount: dr.received, diffReason: dr.reason, diffNote: dr.note, activeAreaId: h.clusterId || undefined }, receiver);
  } finally { RECEIPT_APPROVING_ = null; }
  if (!r.ok) return r;
  logAudit_('receipt_diff_approved', user.id, h.id);
  return { ok: true, approved: true, handoff: r.handoff };
}
function actionAcknowledgeSecondApproval_(req, user) {
  requireAdminOrFinance_(user);
  var h = getById_(SHEETS.HANDOFFS, req.id);
  if (!h) return { ok: false, error: 'not_found' };
  if (!h.requiresSecondApproval) return { ok: false, error: 'not_flagged' };
  if (h.secondApprovedBy) return { ok: false, error: 'already_acknowledged' };
  // Four eyes means two different people — nothing upstream of this stops an
  // admin/finance account from also being the assigned collector/cluster
  // manager who confirmed the handoff (validateEntity_ only checks that the
  // two chain roles differ from each other, not that either differs from
  // every admin/finance account), so the confirmer must be blocked here
  // explicitly, same reasoning as the fromUserId/toUserId guard on
  // actionResolveDispute_.
  if (h.confirmedBy === user.id || h.resolvedBy === user.id) return { ok: false, error: 'conflict_of_interest' };
  h.secondApprovedBy = user.id;
  h.secondApprovedAt = new Date().toISOString();
  writeRow(SHEETS.HANDOFFS, h);
  logAudit_('acknowledge_second_approval', user.id, h.id);
  return { ok: true, handoff: h };
}

function actionDisputeHandoff_(req, user) {
  var h = getById_(SHEETS.HANDOFFS, req.id);
  if (!h) return { ok: false, error: 'not_found' };
  if (h.status !== 'pending') return { ok: false, error: 'not_pending' };
  if (h.fromUserId === user.id) return { ok: false, error: 'conflict_of_interest' };
  if (user.role !== 'admin' && h.toUserId !== user.id) return { ok: false, error: 'forbidden' };
  if (!inActiveArea_(user, h)) return { ok: false, error: 'other_area' };

  h.status = 'disputed';
  h.disputeNote = req.note || '';
  h.disputedAt = new Date().toISOString();
  // who raised it: they may not settle it too (security review 2026-10-04)
  h.disputedBy = user.id;
  writeRow(SHEETS.HANDOFFS, h);
  logAudit_(h.toUserId === user.id ? 'dispute_handoff' : 'admin_dispute_on_behalf', user.id, h.id);
  notifyDispute_(h);
  return { ok: true, handoff: h };
}

function releaseConsumed_(h) {
  linkRows_(SHEETS.ENTRIES, h.sourceEntryIds, null);
  linkRows_(SHEETS.HANDOFFS, h.sourceHandoffIds, null);
}
// Points a set of rows at the handover that took them (or at nobody), in one go.
function linkRows_(name, ids, holderId) {
  if (!ids || !ids.length) return;
  var want = Object.create(null); ids.forEach(function (id) { want[id] = 1; });
  var rows = readSheet(name).filter(function (r) { return want[r.id]; });
  rows.forEach(function (r) { r.consumedBy = holderId; });
  writeRows_(name, rows);
}
// A save cut short leaves a handover without all its links, and a retry would then move the
// same cash twice or strand it (2026-10-30). Before cash moves, and on the daily check, the
// links are put right from the handovers themselves: a row a live handover lists is taken;
// a row still pointing at a returned, rejected or cancelled one is free. A الموازنة's deposit
// lists its day without taking it, so it plays no part. Runs under the lock.
function healLinks_() {
  var hs = readSheet(SHEETS.HANDOFFS), es = readSheet(SHEETS.ENTRIES), hById = Object.create(null), eById = Object.create(null);
  hs.forEach(function (h) { hById[h.id] = h; }); es.forEach(function (e) { eById[e.id] = e; });
  var dead = { voided: 1, returned: 1, rejected: 1 }, fixE = Object.create(null), fixH = Object.create(null);
  // an entry an earlier release let go of belongs to its approved batch
  es.forEach(function (e) { if (e.releasedByBatch && !e.consumedBy && !e.voided) { e.consumedBy = e.releasedByBatch; fixE[e.id] = e; } });
  function each(h, fn) {
    (h.sourceEntryIds || []).forEach(function (id) { var e = eById[id]; if (e && !e.voided) fn(e, fixE); });
    (h.sourceHandoffIds || []).forEach(function (id) { var s = hById[id]; if (s && !dead[s.status]) fn(s, fixH); });
  }
  var list = hs.filter(function (h) { return !h.direct; });
  list.filter(function (h) { return dead[h.status]; }).forEach(function (h) {
    each(h, function (r, fix) { if (r.consumedBy === h.id) { r.consumedBy = null; fix[r.id] = r; } });
  });
  list.filter(function (h) { return !dead[h.status]; }).forEach(function (h) {
    each(h, function (r, fix) { if (!r.consumedBy) { r.consumedBy = h.id; fix[r.id] = r; } });
  });
  var e2 = Object.keys(fixE).map(function (k) { return fixE[k]; }), h2 = Object.keys(fixH).map(function (k) { return fixH[k]; });
  if (!e2.length && !h2.length) return 0;
  writeRows_(SHEETS.ENTRIES, e2); writeRows_(SHEETS.HANDOFFS, h2);
  logAudit_('heal_links', 'system', e2.concat(h2).map(function (r) { return r.txNo || r.id; }).slice(0, 40).join(', '));
  return e2.length + h2.length;
}

function actionResolveDispute_(req, user) {
  requireAdminOrFinance_(user);
  var h = getById_(SHEETS.HANDOFFS, req.id);
  if (!h) return { ok: false, error: 'not_found' };
  if (h.status !== 'disputed') return { ok: false, error: 'not_disputed' };
  // an admin/finance account that is also a party to this specific handoff
  // (e.g. also holds a store/cluster assignment) may not rule on its own
  // dispute — route it to a different admin.
  if (h.fromUserId === user.id || h.toUserId === user.id || h.createdBy === user.id) return { ok: false, error: 'conflict_of_interest' };
  // an admin who flagged a handover on someone's behalf and then settled it
  // would have confirmed it alone, at any amount (security review 2026-10-04)
  if (h.disputedBy === user.id) return { ok: false, error: 'conflict_of_interest' };

  var flagLarge = false;
  if (req.resolution === 'confirm') {
    // The amount the receiver actually got, when the dispute was a shortage;
    // left out, the declared amount stands.
    var declared = Number(h.amount);
    var received = req.receivedAmount === undefined || req.receivedAmount === null || req.receivedAmount === ''
      ? declared : Number(req.receivedAmount);
    if (!isFinite(received) || received < 0) return { ok: false, error: 'invalid_amount' };
    if (declared > 0 && received <= 0.004) return { ok: false, error: 'received_zero' };
    if (received > declared + 0.005 && received > declared + runningShortOf_(h) + 0.005) return { ok: false, error: 'received_over' };
    var shortfall = Math.round((declared - received) * 100) / 100;
    h.receivedAmount = received;
    if (Math.abs(shortfall) > 0.01) {
      h.originalAmount = declared;
      h.amount = received;
      h.shortfall = shortfall;
      h.breakdown = receivedBreakdown_(h.breakdown, received, shortfall);
    }
    h.status = 'confirmed';
    h.confirmedAt = new Date().toISOString();
    // the person who settled it is the one who approved it
    h.confirmedBy = user.id;
    h.confirmedViaDispute = true;
    var threshold = secondApprovalThreshold_();
    if (threshold > 0 && received >= threshold) {
      h.requiresSecondApproval = true;
      h.secondApprovalThresholdAtTime = threshold;
      flagLarge = true;
    }
  } else if (req.resolution === 'reject') {
    h.status = 'rejected';
    releaseConsumed_(h);
  } else {
    return { ok: false, error: 'invalid_resolution' };
  }
  h.resolvedBy = user.id;
  h.resolvedAt = new Date().toISOString();
  h.resolutionNote = req.note || '';
  writeRow(SHEETS.HANDOFFS, h);
  logAudit_('resolve_dispute', user.id, h.id);
  [h.fromUserId, h.toUserId].forEach(function (id) { nmHandoffMail_(getById_(SHEETS.USERS, id), h.status === 'rejected' ? 'resolved_reject' : 'resolved_confirm', h, { by: user.id }); });
  var told = {}; told[h.fromUserId] = 1; told[h.toUserId] = 1; told[user.id] = 1;
  if (flagLarge) escalateLargeAmount_(h, told);
  if (h.shortfall && h.status === 'confirmed') escalateShortfall_(h, told);
  return { ok: true, handoff: h };
}

// A collector's running balance (2026-12-09, the owner: "every collector should have a running balance based on
// what he confirmed he received"). In: every receipt he confirmed (its received amount). Out: each deposit or
// handover to another collector, by the received rows it took. A deposit above what he held (DEP_OVER_MAX_) leaves
// him a credit that the next deposit uses: credit = the sum of overDeposit.by over his deposits (negative once used).
function collectorCredit_(userId, H) {
  var c = 0;
  (H || readSheet(SHEETS.HANDOFFS)).forEach(function (d) {
    if (d && d.kind === 'deposit' && d.fromUserId === userId && d.status !== 'voided' && d.overDeposit) c += Number(d.overDeposit.by || 0);
    else if (d && d.kind === 'collector_to_collector' && d.fromUserId === userId && d.creditUsed && ['rejected', 'voided', 'returned'].indexOf(d.status) < 0) c -= Number(d.creditUsed || 0);
  });
  return Math.round(c * 100) / 100;
}
function collectorBalance_(userId) {
  var H = readSheet(SHEETS.HANDOFFS);
  var held = H.filter(function (h) { return (h.kind === 'cluster_to_collector' || h.kind === 'collector_to_collector') && h.toUserId === userId && h.status === 'confirmed' && !h.consumedBy; });
  var heldAmt = Math.round(held.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0) * 100) / 100;
  var credit = collectorCredit_(userId, H);
  return { held: held, heldAmount: heldAmt, credit: credit, balance: Math.round((heldAmt - credit) * 100) / 100 };
}
function actionCollectorLedger_(req, user) {
  var who = req.userId && req.userId !== user.id ? String(req.userId) : user.id;
  if (who !== user.id && ['admin', 'finance'].indexOf(user.role) < 0 && !isCompanyWide_(user.role)) return { ok: false, error: 'forbidden' };
  var H = readSheet(SHEETS.HANDOFFS), byId = Object.create(null);
  H.forEach(function (h) { if (h && h.id) byId[h.id] = h; });
  var ev = [], outs = Object.create(null);
  H.forEach(function (h) {
    if (!h || (h.kind !== 'cluster_to_collector' && h.kind !== 'collector_to_collector') || h.toUserId !== who || h.status !== 'confirmed') return;
    var amt = Number(h.amount || 0);
    var inAt = h.confirmedAt || h.createdAt, cons = h.consumedBy ? byId[h.consumedBy] : null;
    if (cons && cons.kind === 'deposit' && cons.bankDate && String(depBankedAt_(cons)) < String(inAt)) inAt = depAvailAt_(h);
    ev.push({ t: 'in', at: inAt, id: h.id, txNo: h.txNo, kind: h.kind, amount: amt, locationId: h.locationId || null, from: h.fromUserId, originalAmount: h.originalAmount != null ? Number(h.originalAmount) : null });
    if (h.consumedBy && byId[h.consumedBy]) { var o = outs[h.consumedBy] || (outs[h.consumedBy] = 0); outs[h.consumedBy] = o + amt; }
  });
  Object.keys(outs).forEach(function (cid) {
    var c = byId[cid], extra = c.kind === 'deposit' && c.overDeposit ? Number(c.overDeposit.by || 0) : c.kind === 'collector_to_collector' ? -Number(c.creditUsed || 0) : 0;
    ev.push({ t: c.kind === 'deposit' ? 'deposit' : 'handon', at: c.kind === 'deposit' ? depBankedAt_(c) : (c.confirmedAt || c.createdAt), id: c.id, txNo: c.txNo, kind: c.kind, amount: -(outs[cid] + extra), extra: extra || 0, to: c.toUserId || null, ref: c.kind === 'deposit' ? (c.bankReference || '') : '', status: c.status,
      short: c.shortDeposit ? Number(c.shortDeposit.short || 0) : 0, due: c.shortDeposit ? Number(c.shortDeposit.due || 0) : null, receiptFlag: !!c.receiptFlag, receiptGap: receiptGap_(c), backdated: !!c.backdated, recordedDay: c.backdated ? (c.recordedDay || riyadhDay_(c.createdAt)) : null, lateReason: c.backdated ? (c.lateReason || '') : '', partial: c.kind === 'deposit' && c.partialDeposit ? { due: c.partialDeposit.due, owed: c.partialDeposit.owedAfter, open: c.partialDeposit.openCount } : null });
  });
  H.forEach(function (c) {
    if (!c || c.kind !== 'deposit' || c.direct || c.fromUserId !== who || c.status === 'voided' || outs[c.id] !== undefined) return;
    var ex = c.overDeposit ? Number(c.overDeposit.by || 0) : 0;
    if (Math.abs(ex) < 0.005) return;
    ev.push({ t: 'deposit', at: depBankedAt_(c), id: c.id, txNo: c.txNo, kind: c.kind, amount: -ex, extra: ex, to: null, ref: c.bankReference || '', status: c.status, short: 0, due: null, receiptFlag: !!c.receiptFlag, receiptGap: receiptGap_(c),
      backdated: !!c.backdated, recordedDay: c.backdated ? (c.recordedDay || riyadhDay_(c.createdAt)) : null, lateReason: c.backdated ? (c.lateReason || '') : '',
      partial: c.partialDeposit ? { due: c.partialDeposit.due, owed: c.partialDeposit.owedAfter, open: c.partialDeposit.openCount } : null });
  });
  ev.sort(function (a, b) { return String(a.at || '') < String(b.at || '') ? -1 : String(a.at || '') > String(b.at || '') ? 1 : (a.t === 'in' ? -1 : 1); });
  var bal = 0;
  ev.forEach(function (e) { bal = Math.round((bal + e.amount) * 100) / 100; e.balance = bal; e.amount = Math.round(e.amount * 100) / 100; });
  ev.forEach(function (e) { e.day = riyadhDay_(e.at); });
  // a statement of account for a period (2026-12-09): opening balance, the period's lines, closing balance
  var df = /^\d{4}-\d{2}-\d{2}$/.test(String(req.dateFrom || '')) ? String(req.dateFrom) : '', dt = /^\d{4}-\d{2}-\d{2}$/.test(String(req.dateTo || '')) ? String(req.dateTo) : '';
  if (df && dt && df > dt) return { ok: false, error: 'invalid_period' };
  var inP = ev.filter(function (e) { return (!df || e.day >= df) && (!dt || e.day <= dt); });
  var before = df ? ev.filter(function (e) { return e.day < df; }) : [];
  var pOpen = before.length ? before[before.length - 1].balance : 0;
  var b = collectorBalance_(who), cap = Number(req.limit) > 0 ? Math.min(2000, Number(req.limit)) : (df || dt ? 2000 : 300);
  var shown = inP.slice(-cap), opening = shown.length && inP.length > shown.length ? Math.round((shown[0].balance - shown[0].amount) * 100) / 100 : pOpen;
  var tin = 0, tout = 0, sh = 0; inP.forEach(function (e) { if (e.amount > 0) tin += e.amount; else tout -= e.amount; if (e.short) sh += e.short; });
  var closing = inP.length ? inP[inP.length - 1].balance : pOpen;
  var u = getById_(SHEETS.USERS, who) || {};
  return { ok: true, userId: who, userName: u.name || '', rows: shown.reverse(), opening: opening, earlier: inP.length - shown.length,
    periodOpening: pOpen, closing: Math.round(closing * 100) / 100, dateFrom: df || null, dateTo: dt || null, shortTotal: Math.round(sh * 100) / 100,
    received: Math.round(tin * 100) / 100, paidOut: Math.round(tout * 100) / 100,
    balance: b.balance, heldAmount: b.heldAmount, credit: b.credit, ledgerBalance: bal };
}

var DEP_OVER_MAX_ = 30;
// A deposit banked on an earlier day and recorded late (2026-12-09, the owner: "the collector can add an old deposit
// he forgot to record; the system works out what was due till that date"). bankDate is the day he went to the bank;
// it is a second date, never handoffDate (the business day of the sales, which every report filters on).
// It banks only the cash he had received by the end of that day; what came later stays held for the next deposit.
var DEP_BACK_MAX_DAYS_ = 60;
// when the cash left the collector's hands: the end of the bank day in Riyadh for a late deposit, else when it was recorded
function depBankedAt_(d) {
  if (d && d.bankDate && /^\d{4}-\d{2}-\d{2}$/.test(String(d.bankDate))) return String(d.bankDate) + 'T20:59:59.000Z';
  return d ? (d.confirmedAt || d.createdAt) : null;
}
// the day a deposit of this collector was banked, for the order check
function depAvailAt_(h) { return h.deputyValidatedAt || h.createdAt || h.confirmedAt; }
function depBankDay_(d) { return d.bankDate || riyadhDay_(d.confirmedAt || d.createdAt); }
function depDayAdd_(day, n) { return new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
// checks a late bank date; returns { error } or { day } ('' = today, an ordinary deposit)
function depLateDay_(req, userId, H) {
  var d = req.bankDate == null ? '' : String(req.bankDate).trim(), today = todayRiyadh_();
  if (!d || d === today) return { day: '' };
  if (!hoDayValid_(d)) return { error: 'invalid_bank_date' };
  if (d > today) return { error: 'bank_date_future' };
  if (d < depDayAdd_(today, -DEP_BACK_MAX_DAYS_)) return { error: 'bank_date_too_old', max: DEP_BACK_MAX_DAYS_ };
  // deposits go in the order they were banked: a later one already on file took every riyal received before it
  var last = '';
  H.forEach(function (x) { if (x && x.kind === 'deposit' && !x.direct && x.fromUserId === userId && x.status !== 'voided') { var b = depBankDay_(x); if (b > last) last = b; } });
  if (last && d < last) return { error: 'bank_date_before_last', last: last };
  return { day: d };
}
// A deposit may also be up to DEP_SHORT_MAX_ less than what is due (2026-12-09, the owner). The deficit stays on the
// collector's running balance (a negative credit), so his next deposit owes it, and management is emailed.
var DEP_SHORT_MAX_ = 200;
function actionRecordDeposit_(req, user) {
  // Whoever holds confirmed collector cash can bank it — including a
  // collector moved off their area since, who would otherwise be left holding
  // cash nobody can move.

  // A deposit recorded for a collector who left (2026-12-13, the owner): the Hail and Hafr Al-Batin collectors left
  // with cash still on their balance that they had already banked. Only an admin, with a reason, the bank reference
  // and the slip. The deposit is the collector's own (fromUserId, his cash, his order of bank days); the admin is
  // createdBy, so he can neither confirm nor reconcile it, and every check below runs on the collector's cash.
  var holder = user, onBehalf = null;
  if (req.forUserId != null && req.forUserId !== '' && String(req.forUserId) !== user.id) {
    if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
    var who = getById_(SHEETS.USERS, String(req.forUserId));
    if (!who) return { ok: false, error: 'not_found' };
    var obReason = String(req.onBehalfReason == null ? '' : req.onBehalfReason).trim();
    if (!req.dryRun) {
      if (!obReason || obReason.length > 300) return { ok: false, error: 'on_behalf_reason_required' };
      if (!String(req.bankReference == null ? '' : req.bankReference).trim()) return { ok: false, error: 'on_behalf_reference_required' };
    }
    holder = { id: who.id, role: who.role };
    onBehalf = { by: user.id, reason: obReason.slice(0, 300), at: new Date().toISOString(), holderActive: who.active !== false };
  }
  // what the collector received from area managers, and from other collectors (2026-10-11)
  var cb = collectorBalance_(holder.id), held = cb.held;
  if (!held.length) return { ok: false, error: 'no_held_cash' };
  // an old deposit (2026-12-09): only what he had received by the end of the bank day
  var late = depLateDay_(req, holder.id, readSheet(SHEETS.HANDOFFS));
  if (late.error) { var le = { ok: false, error: late.error }; if (late.last) le.last = late.last; if (late.max) le.max = late.max; return le; }
  var bankDay = late.day, lateReason = '';
  if (bankDay) {
    // a request counts from the day it could reach him (sent, or approved by the deputy), not the day he tapped
    // confirm: a collector who confirms old requests late still banked their cash then (2026-12-09, Arar)
    held = held.filter(function (h) { return riyadhDay_(depAvailAt_(h)) <= bankDay; });
    if (!held.length) return { ok: false, error: 'no_held_cash_on_date', bankDate: bankDay };
    lateReason = String(req.lateReason == null ? '' : req.lateReason).trim();
    if (!req.dryRun && (!lateReason || lateReason.length > 300)) return { ok: false, error: 'late_reason_required' };
  }
  var amount = held.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0);
  // what he owes the bank now: the cash held less any credit left by an earlier deposit above it
  var due = Math.round((amount - cb.credit) * 100) / 100, typedAmt = null;
  // the collector types the amount he is banking (2026-10-12): it must be exactly
  // the cash he holds, or nothing is recorded and he recounts
  // A few riyals more may go in (2026-12-09, the owner): up to DEP_OVER_MAX_ above the cash held, only when the
  // slip the collector uploaded was read on his phone with the same amount he typed. Less than held is still
  // refused. What went in above stays on the deposit as overBanked, for Finance, and is audited.
  // A part of what is due may be banked (2026-12-09, the owner: "he may deposit part, not all; set it off totally or
  // partially, and avoid any risk of fraud"). It settles his requests oldest first, never his choice: a request is
  // closed only when the money (this deposit plus any credit) covers it in full; what is left over is carried as
  // credit (overDeposit.by, the same mechanism as a small over-deposit) toward the next request. Requests not
  // covered stay with him, keep aging (held-too-long alerts) and the next deposit owes them. Every part deposit is
  // audited and mailed to management with what he still owes and the last day his balance was zero.
  var fifo = held.slice().sort(function (a, b) { var x = String(depAvailAt_(a) || ''), y = String(depAvailAt_(b) || ''); return x < y ? -1 : x > y ? 1 : (String(a.id) < String(b.id) ? -1 : 1); });
  var overBy = 0, partial = null;
  if (req.depositAmount != null && req.depositAmount !== '') {
    var typed = Number(req.depositAmount);
    if (!(typed > 0)) return { ok: false, error: 'deposit_amount_required' };
    var over = Math.round((typed - due) * 100) / 100;
    if (over < -0.005) {
      var pool = Math.round((typed + cb.credit) * 100) / 100, take = [];
      for (var fi = 0; fi < fifo.length; fi++) {
        var fa = Math.round(Number(fifo[fi].amount || 0) * 100) / 100;
        if (fa > pool + 0.005) break; // oldest first: never skip to a smaller, newer request
        take.push(fifo[fi]); pool = Math.round((pool - fa) * 100) / 100;
      }
      held = take;
      amount = held.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0);
      partial = { due: due, typed: typed, settledCount: take.length, openCount: fifo.length - take.length, owedAfter: Math.round((due - typed) * 100) / 100, creditAfter: pool };
    }
    if (over > 0.005) {
      if (over > DEP_OVER_MAX_ + 0.005) return { ok: false, error: 'deposit_over_limit', held: due, max: DEP_OVER_MAX_ };
      var orc = depReceiptCheck_(req.receiptCheck);
      if (!orc || orc.amountOk !== true || orc.readAmount == null || Math.abs(orc.readAmount - typed) > 0.005)
        return { ok: false, error: 'deposit_over_needs_slip', held: due };
    }
    typedAmt = typed; overBy = Math.round((typed - amount) * 100) / 100;
  } else if (Math.abs(cb.credit) > 0.005) {
    // an older screen that sends no amount banks exactly what is due
    typedAmt = due > 0 ? due : null; overBy = typedAmt != null ? Math.round((typedAmt - amount) * 100) / 100 : 0;
  }
  // a receipt that reads more than 5 SAR away is not accepted; an admin may still record it for him, with a reason
  var rc0 = req.dryRun || onBehalf ? null : depReceiptJudge_(depReceiptCheck_(req.receiptCheck), typedAmt != null ? typedAmt : amount);
  if (rc0 && rc0.readAmount != null && rc0.amountOk === false) {
    try { logAudit_('deposit_refused_receipt', user.id, 'typed ' + (typedAmt != null ? typedAmt : amount) + ', receipt ' + rc0.readAmount + ', photo ' + String(req.attachmentId || '')); } catch (eRf) {}
    return { ok: false, error: 'receipt_amount', readAmount: rc0.readAmount, gap: receiptGap_({ receiptCheck: rc0, amount: typedAmt != null ? typedAmt : amount }) };
  }
  var breakdown = sumBreakdowns_(held.map(function (h) { return h.breakdown; }));
  var perCluster = collectorPerCluster_(held);

  var dctx = hoDateCtx_(), dcand = { createdAt: new Date().toISOString(), sourceEntryIds: [], sourceHandoffIds: held.map(function (h) { return h.id; }) };
  // what the deposit is made of, day by day (2026-12-07): cash held from earlier days is named as such
  var heldDays = [];
  try { heldDays = depHeldDays_(dctx, held); } catch (eDays) { heldDays = []; }
  if (req.dryRun) { var dr = hoDryRun_(dctx, dcand); dr.fifo = fifo.map(function (h) { return { id: h.id, txNo: h.txNo || '', day: hoDay_(dctx, h), amount: Math.round(Number(h.amount || 0) * 100) / 100 }; }); if (partial) dr.partial = partial; dr.heldDays = heldDays; dr.heldAmount = Math.round(amount * 100) / 100; dr.credit = cb.credit; dr.dueAmount = due; dr.overMax = DEP_OVER_MAX_; dr.bankDate = bankDay || null; dr.heldCount = held.length; dr.laterHeld = Math.round((cb.heldAmount - fifo.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0)) * 100) / 100; dr.backMax = DEP_BACK_MAX_DAYS_; return dr; }
  var derr = hoStampDate_(dctx, dcand, req.handoffDate, req.dateChangeReason, user);
  if (derr) return { ok: false, error: derr };

  // A bank deposit needs its slip (2026-10-17): a photo or PDF the depositor
  // uploaded first (uploadEntryPhoto, one use, only by its uploader), or one an
  // older screen still sends inline. Deposits recorded before keep what they had.
  var attachmentId = null, slipPhoto = null;
  if (req.attachmentId) {
    slipPhoto = getById_(SHEETS.ENTRY_PHOTOS, String(req.attachmentId));
    if (!slipPhoto || slipPhoto.uploadedBy !== user.id || slipPhoto.usedBy) return { ok: false, error: 'invalid_photo' };
    attachmentId = slipPhoto.id;
  } else if (req.fileBase64) {
    if (String(req.fileBase64).length > 8000000) return { ok: false, error: 'invalid_input' };
    attachmentId = saveDepositSlip_(req.fileBase64, req.fileName, req.fileMime);
  } else return { ok: false, error: 'deposit_needs_photo' };

  var deposit = {
    id: Utilities.getUuid(),
    kind: 'deposit',
    fromUserId: holder.id,
    toUserId: null,
    amount: amount,
    breakdown: breakdown,
    perCluster: perCluster,
    bankReference: req.bankReference || '',
    attachmentId: attachmentId,
    sourceEntryIds: [],
    sourceHandoffIds: held.map(function (h) { return h.id; }),
    consumedBy: null,
    status: 'completed',
    createdAt: new Date().toISOString(),
    confirmedAt: new Date().toISOString(),
    confirmedBy: user.id,
    heldDays: heldDays
  };
  if (onBehalf) { deposit.createdBy = user.id; deposit.onBehalf = onBehalf; }
  // the receipt as the app read it on the depositor's phone (2026-12-07). A receipt that does not
  // match what was typed, or that could not be read, never stops the deposit: it is recorded,
  // flagged, and management is told.
  var rc = depReceiptJudge_(depReceiptCheck_(req.receiptCheck), typedAmt != null ? typedAmt : amount);
  if (rc) { deposit.receiptCheck = rc; if (rc.status === 'mismatch' || rc.status === 'unread') deposit.receiptFlag = true; }
  HO_DATE_FIELDS_.forEach(function (k) { if (dcand[k] !== undefined) deposit[k] = dcand[k]; });
  // the bank got the typed amount: the deposit says so, its requests stay as they are
  // the bank got the typed amount: above what was held it is a credit (overBanked), below it a credit used
  if (Math.abs(overBy) > 0.005) { deposit.amount = Math.round((amount + overBy) * 100) / 100; deposit.overBanked = overBy; deposit.overDeposit = { heldAmount: Math.round(amount * 100) / 100, by: overBy, creditBefore: cb.credit }; }
  // the city accountant who must confirm it (2026-12-09)
  try { deposit.acct = depAcctFor_(deposit, holder.id); } catch (eAc) { deposit.acct = { status: 'pending', ids: [], cities: [] }; }
  if (partial) {
    // the last day his running balance was zero before this deposit: a balance never cleared is a float, whatever the request dates say
    var lz = null;
    try { (actionCollectorLedger_({ limit: 2000 }, { id: holder.id, role: 'collector' }).rows || []).some(function (r) { if (r.balance <= 0.005) { lz = r.day; return true; } return false; }); } catch (eZ) { lz = null; }
    partial.lastZeroDay = lz; deposit.partialDeposit = partial; deposit.partialFlag = true;
  }
  if (bankDay) { deposit.bankDate = bankDay; deposit.backdated = true; deposit.lateReason = lateReason.slice(0, 300); deposit.recordedDay = todayRiyadh_(); }
  writeRow(SHEETS.HANDOFFS, deposit);
  if (slipPhoto) claimPhoto_(slipPhoto.id, deposit.id);
  if (overBy > 0.005) { try { logAudit_('deposit_over_held', user.id, deposit.id + ' +' + overBy); } catch (eO) {} }
  else if (overBy < -0.005) { try { logAudit_('deposit_credit_used', user.id, deposit.id + ' ' + overBy); } catch (eO) {} }
  linkRows_(SHEETS.HANDOFFS, deposit.sourceHandoffIds, deposit.id);
  logAudit_('record_deposit', user.id, deposit.id);
  if (onBehalf) { try { logAudit_('deposit_on_behalf', user.id, deposit.id + ' for ' + holder.id + ': ' + onBehalf.reason); } catch (eOb) {} }
  hoAuditDate_(deposit, user);
  if (deposit.backdated) {
    try { logAudit_('deposit_backdated', user.id, deposit.id + ' banked ' + bankDay + ' recorded ' + deposit.recordedDay); } catch (eB) {}
    try { notifyDepositLate_(deposit); } catch (eBN) { console.error('late deposit mail: ' + eBN); }
  }
  if (deposit.partialFlag) {
    // the last day his running balance was zero: a balance never cleared is a float, whatever the request dates say
    try { logAudit_('deposit_partial', user.id, deposit.id + ' banked ' + partial.typed + ' of ' + partial.due + ', owes ' + partial.owedAfter); } catch (eS) {}
    try { notifyDepositPartial_(deposit); } catch (eSN) { console.error('partial deposit mail: ' + eSN); }
  }
  if (deposit.receiptFlag) {
    try { logAudit_('deposit_receipt_flag', user.id, deposit.id + ' ' + rc.status); } catch (eA) {}
    try { notifyReceiptFlag_(deposit); } catch (eN) { console.error('receipt flag mail: ' + eN); }
  }
  try { notifyDepositToConfirm_(deposit); } catch (eDc) { console.error('deposit confirm mail: ' + eDc); }
  return { ok: true, handoff: deposit };
}

// ---------- A city's accountant confirms its deposits (2026-12-09, the owner) ----------
// "assign an accountant from the finance team to receive the collectors' deposits by mail daily and confirm them;
// one accountant per city, so every branch of that city is under him". The city master record names him
// (city.accountantUserId, finance or accountant role). A deposit names the accountants of the cities its cash came
// from; any of them confirms it (or rejects it, with a reason). A city with no accountant falls back to every
// finance user. Until he decides, the deposit counts and shows "awaiting accountant". A rejection cancels the
// deposit: its requests go back to the collector, his credit from it is gone, and management is told.
// This is authority, not visibility (trap 2): it is checked here, never derived from isCompanyWide_.
var DEP_CONFIRM_ROLES_ = ['accountant', 'finance'];
function depCitiesOf_(dep, fromUserId) {
  var locs = readSheet(SHEETS.LOCATIONS), byId = Object.create(null), set = {};
  locs.forEach(function (l) { byId[l.id] = l; });
  function addLoc(id) { var l = id ? byId[id] : null; if (l && l.city) set[normalizeName_(l.city)] = l.city; }
  addLoc(dep.locationId);
  (dep.perCluster || []).forEach(function (pc) { (pc.perLocation || []).forEach(function (pl) { addLoc(pl.locationId); }); });
  // the requests it closed name their own branch
  if (dep.sourceHandoffIds && dep.sourceHandoffIds.length) {
    var want = Object.create(null); dep.sourceHandoffIds.forEach(function (id) { want[id] = 1; });
    readSheet(SHEETS.HANDOFFS).forEach(function (h) { if (want[h.id]) { addLoc(h.locationId); (h.perCluster || []).forEach(function (pc) { (pc.perLocation || []).forEach(function (pl) { addLoc(pl.locationId); }); }); } });
  }
  // a deposit that closed no request yet (a part deposit carried as credit): the cities of the collector's branches
  if (!Object.keys(set).length && fromUserId) locs.forEach(function (l) { if (l.collectorUserId === fromUserId && l.active !== false) addLoc(l.id); });
  return set;
}
function depAcctFor_(dep, fromUserId) {
  var set = depCitiesOf_(dep, fromUserId), ids = [], cities = [];
  var users = Object.create(null); readSheet(SHEETS.USERS).forEach(function (u) { users[u.id] = u; });
  readSheet(SHEETS.CITIES).forEach(function (c) {
    var k = normalizeName_(c.name || '');
    if (!set[k]) return;
    cities.push(c.name);
    var u = c.accountantUserId ? users[c.accountantUserId] : null;
    if (u && u.active !== false && DEP_CONFIRM_ROLES_.indexOf(u.role) >= 0 && u.id !== fromUserId && ids.indexOf(u.id) < 0) ids.push(u.id);
  });
  Object.keys(set).forEach(function (k) { if (cities.map(normalizeName_).indexOf(k) < 0) cities.push(set[k]); });
  return { status: 'pending', ids: ids, cities: cities };
}
// may this person confirm or reject this deposit?
function depCanConfirm_(dep, user) {
  if (!dep || dep.kind !== 'deposit' || dep.direct || !dep.acct) return false;
  if (dep.fromUserId === user.id || dep.createdBy === user.id) return false;
  if (user.role === 'admin') return true;
  if (DEP_CONFIRM_ROLES_.indexOf(user.role) < 0) return false;
  // more than 5 SAR away from its receipt: finance decides, whoever the city's accountant is
  var fg = user.role === 'finance' ? receiptGap_(dep) : null;
  if (fg != null && Math.abs(fg) > RECEIPT_TOL_) return true;
  var ids = dep.acct.ids || [];
  if (ids.length) return ids.indexOf(user.id) >= 0;
  return user.role === 'finance';
}
// what the receipt read, less what the deposit carries now (null: nothing read, or the same amount)
function receiptGap_(d) {
  var rc = d && d.receiptCheck; if (!rc || rc.readAmount == null || rc.status === 'skipped') return null;
  var g = Math.round(Number(rc.readAmount) * 100) - Math.round(Number(d.amount || 0) * 100);
  return g ? g / 100 : null;
}
function depConfirmRow_(d) {
  return { recordedBy: d.createdBy || d.fromUserId, id: d.id, txNo: d.txNo || '', fromUserId: d.fromUserId, amount: Number(d.amount || 0), bankReference: d.bankReference || '', bankDate: d.bankDate || null,
    createdAt: d.createdAt, attachmentId: d.attachmentId || null, receiptFlag: !!d.receiptFlag, receiptCheck: d.receiptCheck || null,
    partialDeposit: d.partialDeposit || null, backdated: !!d.backdated, lateReason: d.lateReason || '', reconciled: !!d.reconciled,
    status: d.status, acct: d.acct, overDeposit: d.overDeposit || null, heldDays: d.heldDays || [], onBehalf: d.onBehalf || null };
}
function depRefKey_(d) { var k = String(d.bankReference == null ? '' : d.bankReference).toUpperCase().replace(/[^A-Z0-9]/g, ''); return k.length >= 4 ? k : ''; }
function actionListDepositsToConfirm_(req, user) {
  if (user.role !== 'admin' && DEP_CONFIRM_ROLES_.indexOf(user.role) < 0) return { ok: false, error: 'forbidden' };
  var since = new Date(Date.now() - 14 * 86400000).toISOString(), refs = Object.create(null);
  // a bank reference belongs to one deposit: the others that carry it are named on the row
  readSheet(SHEETS.HANDOFFS).forEach(function (d) { var k = d && d.kind === 'deposit' && d.status !== 'voided' ? depRefKey_(d) : ''; if (k) (refs[k] = refs[k] || []).push(d.txNo || d.id); });
  var rows = readSheet(SHEETS.HANDOFFS).filter(function (d) {
    if (!d || d.kind !== 'deposit' || d.direct || !d.acct) return false;
    var mine = depCanConfirm_(d, user) || (d.acct.by === user.id);
    if (!mine) return false;
    return d.acct.status === 'pending' ? d.status === 'completed' : String(d.acct.at || '') >= since;
  }).map(function (d) { var r = depConfirmRow_(d), k = depRefKey_(d); r.sameRef = k ? refs[k].filter(function (x) { return x !== (d.txNo || d.id); }).slice(0, 5) : []; return r; });
  rows.sort(function (a, b) { var pa = a.acct.status === 'pending' ? 0 : 1, pb = b.acct.status === 'pending' ? 0 : 1; return pa - pb || (String(a.createdAt) < String(b.createdAt) ? -1 : 1); });
  return { ok: true, deposits: rows };
}
function actionConfirmDeposit_(req, user) {
  var dep = getById_(SHEETS.HANDOFFS, String(req.id || ''));
  if (!dep || dep.kind !== 'deposit' || dep.direct || !dep.acct) return { ok: false, error: 'not_found' };
  if (dep.fromUserId === user.id || dep.createdBy === user.id) return { ok: false, error: 'conflict_of_interest' };
  if (!depCanConfirm_(dep, user)) return { ok: false, error: 'forbidden' };
  if (dep.acct.status !== 'pending' || dep.status !== 'completed') return { ok: false, error: 'already_decided' };
  var decision = String(req.decision || ''), note = String(req.note == null ? '' : req.note).trim().slice(0, 1000), at = new Date().toISOString();
  if (decision === 'confirm') {
    // more than 5 SAR away from its receipt: the accountant cannot accept it; finance or an admin may, in writing
    var rGap = receiptGap_(dep);
    if (rGap != null && Math.abs(rGap) > RECEIPT_TOL_) {
      if (user.role !== 'admin' && user.role !== 'finance') return { ok: false, error: 'receipt_gap', gap: rGap };
      if (!note) return { ok: false, error: 'note_required' };
    }
    dep.acct = Object.assign({}, dep.acct, { status: 'confirmed', by: user.id, at: at, note: note });
    writeRow(SHEETS.HANDOFFS, dep);
    logAudit_('deposit_confirmed', user.id, dep.id + (note ? ': ' + note : ''));
    return { ok: true, deposit: depConfirmRow_(dep) };
  }
  if (decision !== 'reject') return { ok: false, error: 'invalid_input' };
  if (!note) return { ok: false, error: 'note_required' };
  if (dep.reconciled || dep.wasReconciled) return { ok: false, error: 'deposit_reconciled', existingTxNo: dep.txNo || '' };
  // cancelled, never deleted: the requests it closed go back to the collector, its credit with them
  dep.acct = Object.assign({}, dep.acct, { status: 'rejected', by: user.id, at: at, note: note });
  dep.status = 'voided'; dep.voidedAt = at; dep.voidedBy = user.id; dep.voidReason = 'accountant: ' + note;
  writeRow(SHEETS.HANDOFFS, dep);
  var back = readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.consumedBy === dep.id; });
  back.forEach(function (h) { h.consumedBy = null; });
  if (back.length) writeRows_(SHEETS.HANDOFFS, back);
  if (dep.attachmentId) { try { var ph = getById_(SHEETS.ENTRY_PHOTOS, dep.attachmentId); if (ph && ph.usedBy === dep.id) { ph.usedBy = null; ph.releasedFrom = dep.id; writeRow(SHEETS.ENTRY_PHOTOS, ph); } } catch (eP) {} }
  logAudit_('deposit_rejected', user.id, dep.id + ' (' + back.length + ' requests back to ' + dep.fromUserId + '): ' + note);
  try { notifyDepositRejected_(dep, user); } catch (eM) { console.error('deposit rejected mail: ' + eM); }
  return { ok: true, deposit: depConfirmRow_(dep), released: back.length };
}
function depConfirmers_(dep) {
  var ids = (dep.acct && dep.acct.ids) || [];
  return readSheet(SHEETS.USERS).filter(function (u) {
    if (u.active === false || u.id === dep.fromUserId || !nmReach_(u)) return false;
    return ids.length ? ids.indexOf(u.id) >= 0 : u.role === 'finance';
  });
}
function notifyDepositToConfirm_(dep) {
  if (!dep.acct) return;
  depConfirmers_(dep).forEach(function (a) { nmHandoffMail_(a, 'deposit_confirm', dep, { by: dep.fromUserId, open: 'deposit_confirm' }); });
}
function notifyDepositRejected_(dep, user) {
  var told = {};
  readSheet(SHEETS.USERS).forEach(function (u) {
    if (u.active === false || told[u.id] || u.id === user.id || !nmReach_(u)) return;
    if (u.id !== dep.fromUserId && ['admin', 'finance', 'operations_manager', 'deputy_operations_manager'].indexOf(u.role) < 0) return;
    told[u.id] = 1;
    nmHandoffMail_(u, 'deposit_rejected', dep, { by: user.id, reason: dep.acct.note });
  });
}
// 15:00 Riyadh, every day (2027-01-01, the owner: "every day send mail for the collector who still have money and for how
// much time"): each collector holding cash gets his own list, with how long he has had it; management gets everyone.
// The clock is the red flags' own: from the moment he received the cash. Once a day, whatever restarts.
var HOLD_MAIL_FLAG_ = 'COLLECTORS_HOLD_MAILED';
function collectorsHolding_(now) {
  var ids = Object.create(null), out = [];
  readSheet(SHEETS.HANDOFFS).forEach(function (h) { if ((h.kind === 'cluster_to_collector' || h.kind === 'collector_to_collector') && h.status === 'confirmed' && !h.consumedBy && h.toUserId) ids[h.toUserId] = true; });
  Object.keys(ids).forEach(function (id) {
    var cb = collectorBalance_(id), due = Math.round((cb.held.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0) - Number(cb.credit || 0)) * 100) / 100;
    if (!(due > 0.004)) return;
    var items = cb.held.map(function (h) { var at = h.resolvedAt || h.confirmedAt || h.createdAt; return { id: h.id, txNo: h.txNo || '', locationId: h.locationId || '', amount: Number(h.amount || 0), since: at, hours: Math.max(0, Math.floor((now - Date.parse(at)) / 3600000)) }; })
      .sort(function (a, b) { return a.since < b.since ? -1 : a.since > b.since ? 1 : 0; });
    out.push({ userId: id, due: due, credit: Number(cb.credit || 0), count: items.length, since: items[0].since, hours: items[0].hours, items: items });
  });
  return out.sort(function (a, b) { return b.hours - a.hours || b.due - a.due; });
}
var HOLD_T_ = {
  en: { dir: 'ltr', sub: 'You still hold {a} SAR, for {t}', h: 'Cash still with you', p: 'This cash has not been banked yet. Deposit it today and record the deposit in the app.', tot: 'Total with you', old: 'Oldest cash held for', no: 'Request', br: 'Branch', am: 'Amount', si: 'Received', lo: 'Held for', d: '{n} d', hr: '{n} h', cr: 'Credit from an earlier deposit, taken off the total', b: 'Open my deposits', ms: 'Collectors still holding cash: {n}, {a} SAR', mh: 'Collectors still holding cash', mp: 'Cash received and not banked at 3 pm, the longest first.', co: 'Collector', rq: 'Requests', al: 'All collectors', nm: 'no email' },
  ar: { dir: 'rtl', sub: 'ما زال لديك {a} ريال منذ {t}', h: 'نقد ما زال لديك', p: 'لم يُودع هذا النقد في البنك بعد. أودعه اليوم وسجل الإيداع في التطبيق.', tot: 'إجمالي ما لديك', old: 'أقدم نقد لديك منذ', no: 'الطلب', br: 'الفرع', am: 'المبلغ', si: 'وقت الاستلام', lo: 'المدة', d: '{n} يوم', hr: '{n} ساعة', cr: 'رصيد من إيداع سابق، خُصم من الإجمالي', b: 'فتح الإيداعات', ms: 'محصلون ما زال لديهم نقد: {n}، بمبلغ {a} ريال', mh: 'محصلون ما زال لديهم نقد', mp: 'نقد استُلم ولم يُودع حتى الساعة 3 عصراً، الأطول مدة أولاً.', co: 'المحصل', rq: 'الطلبات', al: 'كل المحصلين', nm: 'بلا بريد' },
  ur: { dir: 'rtl', sub: 'آپ کے پاس ابھی {a} ریال ہیں، {t} سے', h: 'آپ کے پاس موجود نقد', p: 'یہ نقد ابھی بینک میں جمع نہیں ہوا۔ آج جمع کریں اور ایپ میں درج کریں۔', tot: 'آپ کے پاس کل', old: 'سب سے پرانا نقد', no: 'درخواست', br: 'برانچ', am: 'رقم', si: 'وصولی کا وقت', lo: 'مدت', d: '{n} دن', hr: '{n} گھنٹے', cr: 'پچھلے جمع کا کریڈٹ، کل سے منہا', b: 'جمع کھولیں', ms: 'جن کلکٹرز کے پاس نقد ہے: {n}، {a} ریال', mh: 'جن کلکٹرز کے پاس نقد ہے', mp: 'وصول شدہ نقد جو 3 بجے تک جمع نہیں ہوا، سب سے پرانا پہلے۔', co: 'کلکٹر', rq: 'درخواستیں', al: 'تمام کلکٹرز', nm: 'ای میل نہیں' }
};
function holdFor_(hours, T) { var d = Math.floor(hours / 24), h = hours % 24; return (d ? T.d.replace('{n}', d) + (h ? ' ' : '') : '') + (h || !d ? T.hr.replace('{n}', h) : ''); }
function holdMail_(u, rows, own) {
  var T = HOLD_T_[userLang_(u)] || HOLD_T_.en, al = T.dir === 'rtl' ? 'right' : 'left';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var when = function (iso) { return new Date(Date.parse(iso) + 3 * 3600000).toISOString().slice(0, 16).replace('T', ' '); };
  var num = function (s) { return '<span dir="ltr" style="unicode-bidi:isolate">' + esc(s) + '</span>'; }, tot = Math.round(rows.reduce(function (s, r) { return s + r.due; }, 0) * 100) / 100, top = rows[0];
  var heads = own ? [T.no, T.br, T.am, T.si, T.lo] : [T.co, T.am, T.rq, T.si, T.lo], body = own ?
    top.items.map(function (x) { var l = x.locationId ? getById_(SHEETS.LOCATIONS, x.locationId) : null; return [num(x.txNo), esc(l ? l.name : ''), num(nmMoney_(x.amount)), num(when(x.since)), esc(holdFor_(x.hours, T)), x.hours]; }) :
    rows.map(function (r) { var w = getById_(SHEETS.USERS, r.userId) || {}; return [esc(w.name || '') + (w.email ? '' : ' (' + esc(T.nm) + ')'), num(nmMoney_(r.due)), num(r.count), num(when(r.since)), esc(holdFor_(r.hours, T)), r.hours]; });
  var sub = own ? T.sub.replace('{a}', nmMoney_(top.due)).replace('{t}', holdFor_(top.hours, T)) : T.ms.replace('{n}', rows.length).replace('{a}', nmMoney_(tot)), link = own ? nmLink_('deposit_due', 'now') : nmLink_('screen', 'collections');
  var html = '<div dir="' + T.dir + '" style="font-family:Tahoma,Arial,sans-serif;color:#1F2720;max-width:680px;text-align:' + al + '"><div style="background:#4D6D51;color:#fff;padding:16px 20px;font-size:20px;font-weight:bold">' + esc(own ? T.h : T.mh) + '</div>' +
    '<p style="margin:14px 0;font-size:15px;line-height:1.6">' + esc(own ? T.p : T.mp) + '</p><table cellpadding="12" cellspacing="0" style="width:100%;background:#FBE7E5;color:#B42318;margin:0 0 14px"><tr><td align="' + al + '" style="font-size:13px">' + esc(own ? T.tot : T.al) + '<br><b style="font-size:24px">' + num(nmMoney_(tot)) + '</b></td><td align="' + al + '" style="font-size:13px">' + esc(T.old) + '<br><b style="font-size:24px">' + esc(holdFor_(top.hours, T)) + '</b></td></tr></table>' +
    '<table cellpadding="8" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:14px"><tr style="background:#E5ECE5">' + heads.map(function (x) { return '<th align="' + al + '">' + esc(x) + '</th>'; }).join('') + '</tr>' +
    body.map(function (c) { return '<tr>' + c.slice(0, 5).map(function (x, i) { return '<td align="' + al + '" style="border-bottom:1px solid #D9D4C7' + (i === 4 && c[5] >= heldThresholdHours_() ? ';color:#B42318;font-weight:bold' : '') + '">' + x + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>' +
    (own && Math.abs(top.credit) > 0.004 ? '<p style="font-size:13px;color:#5A635B">' + esc(T.cr) + ': ' + num(nmMoney_(top.credit)) + '</p>' : '') +
    '<p style="margin:18px 0"><a href="' + esc(link) + '" style="background:#4D6D51;color:#fff;padding:12px 20px;text-decoration:none;font-weight:bold">' + esc(T.b) + '</a></p></div>';
  var text = sub + '\n\n' + body.map(function (c) { return c.slice(0, 5).join(' | ').replace(/<[^>]+>/g, ''); }).join('\n') + '\n\n' + link;
  return { subject: sub, text: text, html: html };
}
function collectorsHoldDaily_() {
  try {
    var props = PropertiesService.getScriptProperties(), today = todayRiyadh_();
    if (props.getProperty(HOLD_MAIL_FLAG_) === today) return { ok: true, skipped: 'already_sent' };
    props.setProperty(HOLD_MAIL_FLAG_, today);
    var rows = collectorsHolding_(Date.now()), sent = 0; if (!rows.length) return { ok: true, sent: 0, holding: 0 };
    var mail = function (u, m) { try { if (sendMail_(u.email, m.subject, m.text, m.html) !== 'none') sent++; } catch (e) { console.error('holding mail: ' + e); } };
    rows.forEach(function (r) { var u = getById_(SHEETS.USERS, r.userId); if (u && u.active !== false && u.email) mail(u, holdMail_(u, [r], true)); });
    readSheet(SHEETS.USERS).forEach(function (u) { if (u.active !== false && u.email && MISSING_HQ_ROLES_.indexOf(u.role) >= 0) mail(u, holdMail_(u, rows, false)); });
    logAudit_('collectors_hold_digest', 'system', rows.length + ' collectors, ' + sent + ' mails');
    return { ok: true, sent: sent, holding: rows.length };
  } catch (e) { console.error('collectors holding: ' + e); return { ok: false }; }
}
// 08:00 Riyadh: each accountant gets the list of deposits still waiting for him, oldest first
var DEP_CONFIRM_MAIL_FLAG_ = 'DEP_CONFIRM_MAILED';
function depositConfirmDaily_() {
  try {
    var props = PropertiesService.getScriptProperties(), today = todayRiyadh_();
    if (props.getProperty(DEP_CONFIRM_MAIL_FLAG_) === today) return { ok: true, skipped: 'already_sent' };
    props.setProperty(DEP_CONFIRM_MAIL_FLAG_, today);
    var pend = readSheet(SHEETS.HANDOFFS).filter(function (d) { return d && d.kind === 'deposit' && !d.direct && d.acct && d.acct.status === 'pending' && d.status === 'completed'; });
    if (!pend.length) return { ok: true, sent: 0 };
    var byUser = {}, users = {};
    pend.forEach(function (d) { depConfirmers_(d).forEach(function (u) { users[u.id] = u; (byUser[u.id] = byUser[u.id] || []).push(d); }); });
    var sent = 0;
    Object.keys(byUser).forEach(function (uid) {
      var u = users[uid], list = byUser[uid].sort(function (a, b) { return String(a.createdAt) < String(b.createdAt) ? -1 : 1; });
      if (!u.email) return;
      var m = depConfirmDigestMail_(list);
      try { if (sendMail_(u.email, m.subject, m.text, m.html) !== 'none') sent++; } catch (eM) { console.error('deposit confirm digest: ' + eM); }
    });
    logAudit_('deposit_confirm_digest', 'system', pend.length + ' deposits waiting, ' + sent + ' mails');
    return { ok: true, sent: sent, waiting: pend.length };
  } catch (e) { console.error('deposit confirm digest: ' + e); return { ok: false }; }
}
function depConfirmDigestMail_(list) {
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var money = function (n) { return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var uname = function (id) { var u = getById_(SHEETS.USERS, id); return u ? u.name : ''; };
  var total = list.reduce(function (s, d) { return s + Number(d.amount || 0); }, 0);
  var link = DEFAULT_APP_URL + '?open=' + encodeURIComponent('deposit_confirm:all');
  var html = '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;color:#1f2a22;max-width:760px">' +
    '<h2 style="margin:0 0 6px;color:#4D6D51">إيداعات بانتظار تأكيدك · Deposits waiting for your confirmation</h2>' +
    '<p style="margin:0 0 12px">' + list.length + ' إيداع · deposits, ' + money(total) + ' SAR. راجع كل إيداع مع كشف البنك ثم أكّده أو ارفضه. · Check each against the bank, then confirm or reject it.</p>' +
    '<table cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:13px">' +
    '<tr style="background:#4D6D51;color:#fff"><th align="right">رقم · No.</th><th align="right">المحصّل · Collector</th><th align="right">المبلغ · Amount</th><th align="right">مرجع البنك · Bank ref</th><th align="right">التاريخ · Date</th></tr>' +
    list.map(function (d, i) { return '<tr style="background:' + (i % 2 ? '#f6f4ee' : '#fff') + '"><td>' + esc(d.txNo || '') + '</td><td>' + esc(uname(d.fromUserId)) + '</td><td dir="ltr" style="font-weight:700">' + money(d.amount) + '</td><td dir="ltr">' + esc(d.bankReference || '') + '</td><td dir="ltr">' + esc(d.bankDate || riyadhDay_(d.createdAt)) + '</td></tr>'; }).join('') +
    '</table><p style="margin:16px 0"><a href="' + esc(link) + '" style="background:#4D6D51;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">فتح شاشة التأكيد · Open the confirmation screen</a></p></div>';
  var text = 'Deposits waiting for your confirmation (' + list.length + ', ' + money(total) + ' SAR)\n' + list.map(function (d) { return (d.txNo || '') + ' ' + uname(d.fromUserId) + ' ' + money(d.amount) + ' ' + (d.bankReference || ''); }).join('\n') + '\n' + link;
  return { subject: 'إيداعات بانتظار التأكيد · Deposits to confirm (' + list.length + ')', text: text, html: html };
}
// The days a deposit's cash comes from: one line per business day of the held handovers, oldest first.
function depHeldDays_(dctx, held) {
  var by = {};
  held.forEach(function (h) {
    var d = String(hoDay_(dctx, h) || '').slice(0, 10);
    var r = by[d] || (by[d] = { day: d, amount: 0, count: 0, txNos: [] });
    r.amount += Number(h.amount || 0); r.count++;
    if (h.txNo && r.txNos.length < 8) r.txNos.push(String(h.txNo));
  });
  return Object.keys(by).sort().map(function (k) { var r = by[k]; r.amount = Math.round(r.amount * 100) / 100; return r; });
}
// The client's reading of the receipt, kept only in a known shape.
var DEP_RC_STATUS_ = ['match', 'mismatch', 'unread', 'skipped'];
// The owner's rule (2027-01-01): the receipt may differ by 5 SAR up or down when its date agrees and the rest does not
// speak against it; a larger difference is not accepted. The amount decides, and it is judged here again, never
// taken from the phone's word.
var RECEIPT_TOL_ = 5;
function depReceiptJudge_(rc, amount) {
  if (!rc || rc.status === 'skipped' || rc.readAmount == null) return rc;
  rc.amountOk = Math.abs(Math.round(rc.readAmount * 100) - Math.round(Number(amount || 0) * 100)) <= RECEIPT_TOL_ * 100;
  // a difference, however small, needs the same date read on the receipt
  var exact = Math.round(rc.readAmount * 100) === Math.round(Number(amount || 0) * 100);
  rc.status = rc.amountOk && (exact ? rc.dateOk !== false && !(rc.referenceOk === false && rc.dateOk !== true) : rc.dateOk === true) ? 'match' : 'mismatch';
  return rc;
}
function depReceiptCheck_(x) {
  if (!x || typeof x !== 'object' || DEP_RC_STATUS_.indexOf(x.status) < 0) return null;
  function str(v) { return v == null ? null : String(v).slice(0, 60); }
  function num(v) { var n = Number(v); return v == null || v === '' || !isFinite(n) ? null : Math.round(n * 100) / 100; }
  function ok(v) { return v === true ? true : v === false ? false : null; }
  return { status: x.status, readAmount: num(x.readAmount), readReference: str(x.readReference), readDate: str(x.readDate),
    // the time and the bank printed on the receipt (2027-01-01, the owner), only in a shape the screens know
    readTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(x.readTime || '')) ? String(x.readTime) : null, readBank: /^[a-z]{2,12}(\+[a-z]{2,12})?$/.test(String(x.readBank || '')) ? String(x.readBank) : null,
    amountOk: ok(x.amountOk), referenceOk: ok(x.referenceOk), dateOk: ok(x.dateOk), checkedAt: new Date().toISOString() };
}
// A part deposit reaches management: admin, finance, operations and the deputy, with what he still owes.
function notifyDepositPartial_(deposit) {
  var p = deposit.partialDeposit || {};
  readSheet(SHEETS.USERS).filter(function (u) { return u.active !== false && ['admin', 'finance', 'operations_manager', 'deputy_operations_manager'].indexOf(u.role) >= 0 && nmReach_(u); }).forEach(function (a) {
    if (a.id === deposit.fromUserId) return;
    nmHandoffMail_(a, 'deposit_partial', deposit, { by: deposit.fromUserId, due: p.due, owed: p.owedAfter, open: p.openCount, zero: p.lastZeroDay || '' });
  });
}
// A deposit below what was due reaches management: admin, finance, operations and the deputy.
function notifyDepositShort_(deposit) {
  var sd = deposit.shortDeposit || {}, copy = {};
  Object.keys(deposit).forEach(function (k) { copy[k] = deposit[k]; });
  copy.originalAmount = sd.due; copy.shortfall = sd.short;
  readSheet(SHEETS.USERS).filter(function (u) { return u.active !== false && ['admin', 'finance', 'operations_manager', 'deputy_operations_manager'].indexOf(u.role) >= 0 && nmReach_(u); }).forEach(function (a) {
    if (a.id === deposit.fromUserId) return;
    nmHandoffMail_(a, 'deposit_short', copy, { by: deposit.fromUserId });
  });
}
// A deposit recorded late reaches the same people as a short one, with both dates and the collector's reason.
function notifyDepositLate_(deposit) {
  readSheet(SHEETS.USERS).filter(function (u) { return u.active !== false && ['admin', 'finance', 'operations_manager', 'deputy_operations_manager'].indexOf(u.role) >= 0 && nmReach_(u); }).forEach(function (a) {
    if (a.id === deposit.fromUserId) return;
    nmHandoffMail_(a, 'deposit_late', deposit, { by: deposit.fromUserId, bankDate: deposit.bankDate, reason: deposit.lateReason });
  });
}
// A flagged receipt reaches every admin and finance account, as a dispute does.
function notifyReceiptFlag_(deposit) {
  readSheet(SHEETS.USERS).filter(function (u) { return (u.role === 'admin' || u.role === 'finance') && nmReach_(u); }).forEach(function (a) {
    if (a.id === deposit.fromUserId) return;
    nmHandoffMail_(a, deposit.receiptCheck.status === 'unread' ? 'receipt_unread' : 'receipt_mismatch', deposit, { by: deposit.fromUserId });
  });
}

// ---------- One filter for every dashboard figure (2026-10-14) ----------
// A handover belongs to a period/place filter when its day is in [dateFrom, dateTo]:
// the business day of its entries (hoDay_, 2026-10-15), never the day it was made,
// so a period means the same days on every screen, and its branch, area and city match. An area request is
// then followed (followRequest_, the Collections screen's own path) to its hand-ons
// and its deposit, which come along with ONLY the part that came from requests in
// the filter: a deposit that banked two areas' cash counts one area's share, never
// the whole. No filter: the rows come back untouched.
var DASH_FILTER_KEYS_ = ['dateFrom', 'dateTo', 'city', 'clusterId', 'locationId'];
function dashFilterOn_(f) { return DASH_FILTER_KEYS_.some(function (k) { return !!(f && f[k]); }); }
function riyadhDay_(iso) {
  var t = Date.parse(iso); if (isNaN(t)) return String(iso || '').slice(0, 10); return new Date(t + 3 * 3600000).toISOString().slice(0, 10); // Riyadh is UTC+3 all year
}
// rows: what the viewer's role already sees; allRows: the whole sheet (to follow chains)
function filterHandoffs_(rows, req, allRows, placeOnly) {
  var f = {}; DASH_FILTER_KEYS_.forEach(function (k) { if (req && req[k] && !(placeOnly && (k === 'dateFrom' || k === 'dateTo'))) f[k] = req[k]; });
  if (!dashFilterOn_(f)) return rows;
  var byId = Object.create(null), scoped = Object.create(null), locById = Object.create(null);
  allRows.forEach(function (h) { byId[h.id] = h; });
  rows.forEach(function (h) { scoped[h.id] = 1; });
  readSheet(SHEETS.LOCATIONS).forEach(function (l) { locById[l.id] = l; });
  var dctx = (f.dateFrom || f.dateTo) ? hoDateCtx_() : null;
  function inF(h) {
    var day = dctx ? hoDay_(dctx, h) : '';
    if (f.dateFrom && day < f.dateFrom) return false;
    if (f.dateTo && day > f.dateTo) return false;
    if (f.locationId && h.locationId !== f.locationId) return false;
    if (f.clusterId) { var lc = h.locationId ? locById[h.locationId] : null; if ((h.clusterId || (lc && lc.clusterId) || null) !== f.clusterId) return false; }
    if (f.city) { var l = h.locationId ? locById[h.locationId] : null; if (!l || l.city !== f.city) return false; }
    return true;
  }
  var out = rows.filter(function (h) {
    if (h.kind === 'collector_to_collector' || (h.kind === 'deposit' && !h.direct)) return false;
    return inF(h);
  });
  // the share of each hand-on and deposit that came from requests in the filter
  var part = Object.create(null);
  allRows.forEach(function (h) {
    if (h.kind !== 'cluster_to_collector' || !inF(h)) return;
    var fr = followRequest_(h, byId);
    if (!fr) return;
    fr.hops.forEach(function (hp) { part[hp.id] = (part[hp.id] || 0) + hp.carried; });
    if (fr.dep) part[fr.dep.id] = (part[fr.dep.id] || 0) + fr.now;
  });
  rows.forEach(function (h) {
    if (!part[h.id] || !scoped[h.id]) return;
    var c = {}; Object.keys(h).forEach(function (k) { c[k] = h[k]; });
    c.fullAmount = Number(h.amount || 0); c.amount = Math.round(part[h.id] * 100) / 100; c.filtered = true;
    out.push(c);
  });
  return out;
}
// ---------- A handover's own date, and the entries' dates under it (2026-10-14) ----------
// Every handover carries handoffDate. Its default is the entries' own date as typed
// on the Entries screen: the one date they share, or the latest of several (then
// dateMismatch warns and lists every date). The sender may change it, but only with
// a reason, never into the future (Riyadh) and never before the oldest entry; the
// change is flagged (dateChanged), stored with who and why, and audited. The default
// is always worked out here: entryDate is never taken from the client.
// Above the first hop the entries are found by walking sourceHandoffIds down.
var HO_DATE_DEPTH_ = 12;
var HO_DATE_FIELDS_ = ['handoffDate', 'entryDate', 'entryDates', 'dateChanged', 'dateChangeReason', 'dateChangedBy', 'dateChangedAt'];
function hoDateCtx_() {
  // a read that bundles several actions (getDashboardAll) shares one context
  var ex = exec_(); if (ex.hoCtx) return ex.hoCtx;
  var c = { hById: Object.create(null), eById: Object.create(null), memo: Object.create(null) };
  // lookups only, nothing here changes a row: the request's shared parse (2026-12-02, speed)
  readSheetRO_(SHEETS.HANDOFFS).forEach(function (h) { c.hById[h.id] = h; });
  // a handover's date needs only each entry's date and whether it was cancelled: read from the small
  // index, not the whole entries sheet (21 MB on 2026-12-02, most of every handover read's time)
  var idx = entryDateIndex_();
  for (var id in idx) if (Object.prototype.hasOwnProperty.call(idx, id)) c.eById[id] = idx[id] ? { date: idx[id] } : { voided: true };
  return c;
}
// entry id -> its date (yyyy-MM-dd), '' when cancelled. Kept in the script cache under the entries
// sheet's version, which every save of an entry changes, so it is never older than the sheet (2026-12-02, speed).
function entryDateIndex_() {
  var ex = exec_(), ver = version_(SHEETS.ENTRIES);
  if (ex.edIdx && ex.edIdx.ver === ver) return ex.edIdx.map;
  var key = 'edix_' + ver, cache = null, map = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  // a request that already parsed the whole sheet builds it from that, with no trip to the cache
  var parsed = ex.rows && ex.rows[SHEETS.ENTRIES] !== undefined;
  if (cache && !parsed) { try { var hit = cacheGetBig_(cache, key); if (hit) map = JSON.parse(hit); } catch (e) { map = null; } }
  if (!map) {
    map = {};
    readSheetRO_(SHEETS.ENTRIES).forEach(function (e) { if (e && e.id) map[e.id] = e.voided ? '' : String(e.date || '').slice(0, 10); });
    if (cache) { try { cachePutBig_(cache, key, JSON.stringify(map), CACHE_TTL_SEC); } catch (e) { /* a full cache never fails a read */ } }
  }
  ex.edIdx = { ver: ver, map: map };
  return map;
}
function hoSrcDates_(c, h, depth) {
  var set = {};
  if (depth > HO_DATE_DEPTH_) return set;
  (h.sourceEntryIds || []).forEach(function (id) {
    var e = c.eById[id];
    if (e && !e.voided && e.date) set[String(e.date).slice(0, 10)] = 1;
  });
  (h.sourceHandoffIds || []).forEach(function (id) {
    var sh = c.hById[id];
    if (!sh) return;
    var sub = c.memo[sh.id] || (c.memo[sh.id] = hoSrcDates_(c, sh, depth + 1));
    Object.keys(sub).forEach(function (d) { set[d] = 1; });
  });
  return set;
}
// { entryDates (sorted, distinct), defaultDate, dateMismatch (more than one date) }
function hoDateInfo_(c, h) {
  var dates = Object.keys(hoSrcDates_(c, h, 0)).sort();
  var def = dates.length ? dates[dates.length - 1] : Utilities.formatDate(new Date(h.createdAt || new Date().toISOString()), 'Asia/Riyadh', 'yyyy-MM-dd');
  return { entryDates: dates, defaultDate: def, dateMismatch: dates.length > 1 };
}
function hoDayValid_(d) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(d)) return false;
  var t = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))));
  return t.toISOString().slice(0, 10) === d;
}
// Sets handoffDate and friends on a handover about to be written; returns an error code or null.
function hoStampDate_(c, h, given, reason, user) {
  var info = hoDateInfo_(c, h);
  h.entryDate = info.defaultDate; h.entryDates = info.entryDates; h.handoffDate = info.defaultDate;
  given = given == null ? '' : String(given).trim();
  if (!given || given === info.defaultDate) return null;
  if (!hoDayValid_(given)) return 'invalid_handoff_date';
  if (given > todayRiyadh_()) return 'handoff_date_future';
  if (info.entryDates.length && given < info.entryDates[0]) return 'handoff_date_before_entries';
  reason = String(reason == null ? '' : reason).trim();
  if (!reason || reason.length > 300) return 'date_reason_required';
  h.handoffDate = given; h.dateChanged = true; h.dateChangeReason = reason;
  h.dateChangedBy = user.id; h.dateChangedAt = new Date().toISOString();
  return null;
}
// The one date rule (2026-10-15): a handover, request or deposit belongs to the business day
// of its entries, its stored handoffDate (the latest entry date unless changed with a reason);
// a row saved before handoffDate existed gets it from the walk. Never its createdAt.
function hoDay_(c, h) { return h.handoffDate || hoDateInfo_(c, h).defaultDate; }
function hoAuditDate_(h, user) { if (h.dateChanged) logAudit_('handoff_date_changed', user.id, h.id); }
// what a read returns: the live entry dates, the stored (or default) handoffDate, the flag and its reason
function hoDecorate_(c, h, row) {
  var info = hoDateInfo_(c, h);
  row.entryDates = info.entryDates; row.dateMismatch = info.dateMismatch;
  row.handoffDate = h.handoffDate || info.defaultDate; row.entryDate = h.entryDate || info.defaultDate;
  if (h.dateChanged) { row.dateChanged = true; row.dateChangeReason = h.dateChangeReason || ''; row.dateChangedBy = h.dateChangedBy || null; }
  return row;
}
// the send forms' preview: the same walk over what the send would carry, nothing written
function hoDryRun_(c, candidate) { return { ok: true, dryRun: true, dates: hoDateInfo_(c, candidate) }; }

function actionListHandoffs_(req, user) {
  var all = readSheet(SHEETS.HANDOFFS), rows = all;
  if (!isCompanyWide_(user.role)) rows = rows.filter(handoffsScope_(user));
  rows = filterHandoffs_(rows, req, all);
  if (req.status) rows = rows.filter(function (h) { return h.status === req.status; });
  if (req.kind) rows = rows.filter(function (h) { return h.kind === req.kind; });
  // recentDays (2026-12-02, speed; the owner: "only the last 15 days"): the last N days, everything still
  // open whatever its age, and the earlier handovers the kept ones were made from, so a chain is never cut.
  // Only screens that show what is open or recent ask for it; history screens still get every row.
  var recentN = Math.floor(Number(req.recentDays));
  var partial = false;
  if (recentN >= 1 && recentN <= 366) {
    var since = addDaysIso_(todayRiyadh_(), -(recentN - 1)), keep = Object.create(null), byIdR = Object.create(null), rdctx = hoDateCtx_();
    rows.forEach(function (h) { byIdR[h.id] = h; });
    var openH = function (h) { return ['pending', 'pending_deputy', 'disputed', 'returned'].indexOf(h.status) >= 0 || (h.kind !== 'deposit' && h.status === 'confirmed' && !h.consumedBy); };
    var stack = [];
    // the phone's activity feed (req.feed, 2026-12-02, speed: 721 KB for an admin): the recent days, and of the older
    // open ones only the viewer's own; no earlier hops, since a post stands alone
    if (req.feed === true) {
      rows.forEach(function (h) { if (hoDay_(rdctx, h) >= since || (openH(h) && (h.toUserId === user.id || h.fromUserId === user.id))) keep[h.id] = 1; });
    } else rows.forEach(function (h) { if (openH(h) || hoDay_(rdctx, h) >= since) { keep[h.id] = 1; stack.push(h); } });
    while (stack.length) {
      var hh = stack.pop();
      (hh.sourceHandoffIds || []).forEach(function (id) { var src = byIdR[id]; if (src && !keep[id]) { keep[id] = 1; stack.push(src); } });
    }
    partial = rows.length > Object.keys(keep).length;
    rows = rows.filter(function (h) { return keep[h.id]; });
  }
  rows.sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
  var dctx = hoDateCtx_();
  rows.forEach(function (h) { hoDecorate_(dctx, h, h); });
  // the screens read only the place and amount of each part; the parts' own breakdowns stay in the sheet
  // (2026-11-06, speed: perCluster and perLocation were 1.3 MB of the 3.9 MB list on live)
  rows.forEach(function (h) {
    if (Array.isArray(h.perCluster)) h.perCluster = h.perCluster.map(function (p) { return { clusterId: p.clusterId, amount: p.amount }; });
    if (Array.isArray(h.perLocation)) h.perLocation = h.perLocation.map(function (p) { var o = { locationId: p.locationId, amount: p.amount }; if (p.units && !h.consumedBy) o.units = p.units; return o; });
  });
  rows = rows.map(function (h) { return blindFor_(h, user); });
  var outL = partial ? { ok: true, handoffs: leanRows_(rows), recentDays: recentN, partial: true } : { ok: true, handoffs: leanRows_(rows) };
  if (user.role === 'collector') { try { outL.myCredit = collectorCredit_(user.id); } catch (eCr) {} }
  return outL;
}

// ---------- The Collections screen: every area request followed to the bank (2026-10-11) ----------
// Read-only. One row per area-manager → collector request the viewer may
// follow, each with where its cash stands now: waiting for the deputy, on its
// way to a collector, held by one, or banked. The deposit itself is never
// sent (it may carry other areas' cash), only its date, number and whether the
// bank statement matched it. Scope: company-wide roles see all; an area manager
// his areas; a collector every request that reached him; a branch manager,
// driver or branch worker their own branch's requests.
function collectionsScope_(user) {
  if (isCompanyWide_(user.role)) return function () { return true; };
  var role = user.role, me = user.id;
  if (role === 'cluster_manager') {
    // his branches only (2026-10-12): the branches of the areas he manages
    var areas = {}; managedAreas_(me).forEach(function (c) { areas[c.id] = 1; });
    var myLocs = {}; readSheet(SHEETS.LOCATIONS).forEach(function (l) { if (areas[l.clusterId]) myLocs[l.id] = 1; });
    var active = activeAreaOf_(me), areaOfLoc = {};
    readSheet(SHEETS.LOCATIONS).forEach(function (l) { areaOfLoc[l.id] = l.clusterId; });
    // a request follows its branch to the area it is in now, and stays with the manager who sent it
    return function (h) {
      if (!((h.locationId && myLocs[h.locationId]) || h.fromUserId === me)) return false;
      return !active || h.clusterId === active || areaOfLoc[h.locationId] === active;
    };
  }
  // a collector: his own only (2026-10-12) — sent to him, or holding it now
  if (role === 'collector') return function (h, hops, holder) { return h.toUserId === me || holder === me; };
  var locs = {};
  readSheet(SHEETS.STORES).forEach(function (s) { if (s.storeManagerUserId === me) locs[s.locationId] = 1; });
  var cars = readSheet(SHEETS.CARS), stores = readSheet(SHEETS.STORES);
  cars.forEach(function (c) { if (c.driverUserId === me && c.locationId) locs[c.locationId] = 1; });
  readSheet(SHEETS.POS).forEach(function (p) {
    if (p.assignedUserId !== me) return;
    var own = p.ownerType === 'car' ? cars : stores, o = null;
    for (var i = 0; i < own.length; i++) if (own[i].id === p.ownerId) { o = own[i]; break; }
    if (o && o.locationId) locs[o.locationId] = 1;
  });
  return function (h) { return !!(h.locationId && locs[h.locationId]); };
}
// Follows one area request to where its cash stands now. The one definition
// of that path: the Collections screen and the dashboard's filtered figures
// both read it. Returns null for a status that is not followed. Each hop says
// what it carried (carried) and the result what is left of the request (now).
function followRequest_(h, byId) {
  var hops = [], cur = h, holder = h.toUserId, stage, stageAt = h.createdAt, dep = null, n = 0;
  // a hop received short carries its share of the gap: the request's cash shrinks in proportion
  var now = Number(h.amount || 0), hopShort = 0;
  if (h.status === 'pending_deputy') stage = 'deputy';
  else if (h.status === 'pending') { stage = 'pending'; stageAt = h.deputyValidatedAt || h.createdAt; }
  else if (h.status === 'returned' || h.status === 'disputed' || h.status === 'rejected') stage = h.status;
  else if (h.status === 'confirmed') {
    stage = 'held'; stageAt = h.resolvedAt || h.confirmedAt || h.createdAt;
    while (cur.consumedBy && byId[cur.consumedBy] && n++ < 20) {
      var nx = byId[cur.consumedBy];
      if (nx.kind === 'collector_to_collector') {
        hops.push({ id: nx.id, txNo: nx.txNo || '', fromUserId: nx.fromUserId, toUserId: nx.toUserId, status: nx.status, at: nx.createdAt, confirmedAt: nx.confirmedAt || null, amount: Number(nx.amount || 0), shortfall: Number(nx.shortfall || 0), carried: now });
        holder = nx.toUserId;
        if (nx.status !== 'confirmed') { stage = nx.status === 'disputed' ? 'disputed' : 'moving'; stageAt = nx.createdAt; break; }
        var decl = nx.originalAmount != null ? Number(nx.originalAmount) : Number(nx.amount || 0);
        if (decl > 0 && Math.abs(decl - Number(nx.amount || 0)) > 0.004) { var after = Math.round(now * Number(nx.amount || 0) / decl * 100) / 100; hopShort += now - after; now = after; hops[hops.length - 1].carried = now; }
        stageAt = nx.confirmedAt || nx.createdAt; cur = nx; continue;
      }
      if (nx.kind === 'deposit' && nx.status !== 'voided') { dep = nx; stage = 'deposited'; stageAt = nx.createdAt; holder = nx.fromUserId; }
      break;
    }
  } else return null;
  return { hops: hops, holder: holder, stage: stage, stageAt: stageAt, dep: dep, now: now, hopShort: hopShort };
}
// ---------- Data health check (2026-10-18) ----------
// Read-only. Walks every live handover and checks, to the cent (0.05 allowed for VAT rounding):
//  sum      a handover's declared amount equals what its sources carried (entries' net + source handovers)
//  deposit  a collector deposit equals the requests it banked
//  link     every source points back at the handover that holds it (consumedBy), and no source is
//           held by two live handovers
//  orphan   an entry or handover consumed by something that does not exist
//  short    shortfall = declared - received; a receipt of 0 without a correction
//  voided   a cancelled entry inside a live handover
//  direct   a direct deposit (الموازنة) equals its entry's amount
//  day      two open sets of sales for one source and day
// Admin and finance only. Nothing is written.
var HEALTH_DEAD_ = { returned: 1, rejected: 1, voided: 1, cutover: 1 };
function actionDataHealthCheck_(req, user) {
  requireManager_(user);
  var H = readSheet(SHEETS.HANDOFFS), E = readSheet(SHEETS.ENTRIES);
  var hById = Object.create(null), eById = Object.create(null), batchIds = Object.create(null);
  H.forEach(function (h) { hById[h.id] = h; });
  E.forEach(function (e) { eById[e.id] = e; });
  try { readSheet(SHEETS.AREA_BULK_BATCHES).forEach(function (b) { batchIds[b.id] = b; }); } catch (eB) {}
  var vatHist = typeof vatHistory_ === 'function' ? vatHistory_() : null;
  var issues = [], checked = { handovers: 0, deposits: 0, entries: E.length };
  function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }
  function add(kind, h, msg, expected, actual) {
    issues.push({ kind: kind, id: h ? h.id : null, txNo: h ? (h.txNo || '') : '', hKind: h ? h.kind : '', status: h ? h.status : '',
      locationId: h ? (h.locationId || null) : null, at: h ? (h.createdAt || null) : null, msg: msg,
      expected: expected == null ? null : r2(expected), actual: actual == null ? null : r2(actual),
      gap: expected == null || actual == null ? null : r2(actual - expected) });
  }
  var holder = Object.create(null); // source id -> live parent ids
  H.forEach(function (h) {
    // a direct deposit (الموازنة) only points at the entry it came from; the entry itself travels on up the chain
    if (HEALTH_DEAD_[h.status] || (h.kind === 'deposit' && h.direct)) return;
    (h.sourceHandoffIds || []).concat(h.sourceEntryIds || []).forEach(function (id) { (holder[id] = holder[id] || []).push(h.id); });
  });
  H.forEach(function (h) {
    if (HEALTH_DEAD_[h.status]) return;
    var declared = h.originalAmount != null ? Number(h.originalAmount) : Number(h.amount || 0);
    var srcH = (h.sourceHandoffIds || []).map(function (id) { return hById[id]; });
    var srcE = (h.sourceEntryIds || []).map(function (id) { return eById[id]; });
    srcH.forEach(function (x, i) { if (!x) add('orphan', h, 'source handover missing: ' + h.sourceHandoffIds[i]); });
    srcE.forEach(function (x, i) { if (!x) add('orphan', h, 'source entry missing: ' + h.sourceEntryIds[i]); });
    srcE.forEach(function (e) { if (e && e.voided) add('voided', h, 'cancelled entry inside a live handover: ' + (e.txNo || e.id)); });
    if (!(h.kind === 'deposit' && h.direct)) srcH.concat(srcE).forEach(function (x) { if (x && x.consumedBy && x.consumedBy !== h.id && !batchIds[x.consumedBy]) add('link', h, 'source ' + (x.txNo || x.id) + ' points at another holder ' + x.consumedBy); });
    // shortfall bookkeeping
    if (h.originalAmount != null) {
      var sh = r2(Number(h.originalAmount) - Number(h.amount || 0));
      if (Math.abs(sh - r2(h.shortfall)) > 0.05) add('short', h, 'shortfall does not equal declared - received', sh, h.shortfall);
    }
    if (h.status === 'confirmed' && declared > 0.004 && Number(h.amount || 0) <= 0.004 && !(h.receiptCorrections || []).length) add('short', h, 'received 0 recorded', declared, 0);
    if (h.kind === 'deposit') {
      if (h.direct) {
        var dd = srcE.reduce(function (a, e) { return a + (e ? Number(e.directDepositAmount || 0) : 0); }, 0);
        if (srcE.length && Math.abs(r2(dd) - r2(h.amount)) > 0.05) add('direct', h, 'direct deposit differs from its entry', dd, h.amount);
        return;
      }
      checked.deposits++;
      var dsum = srcH.reduce(function (a, x) { return a + (x ? Number(x.amount || 0) : 0); }, 0);
      if (Math.abs(r2(dsum + Number(h.overBanked || 0)) - r2(h.amount)) > 0.05) add('deposit', h, 'deposit differs from the requests it banked', dsum, h.amount);
      return;
    }
    checked.handovers++;
    if (h.viaBulkBatch) return; // built from the deputy-approved batch's own figures
    var fromH = srcH.reduce(function (a, x) { return a + (x ? Number(x.amount || 0) : 0); }, 0);
    var liveE = srcE.filter(function (e) { return e && !e.voided; });
    var fromE = liveE.length ? Number(computeNet_(liveE, vatHist).netCashOwed || 0) : 0;
    if (!srcH.length && !srcE.length) return;
    var expect = fromH + fromE - Number(h.creditUsed || 0);
    if (Math.abs(r2(expect) - r2(declared)) > 0.05) add('sum', h, 'declared amount differs from what its sources carried', expect, declared);
  });
  Object.keys(holder).forEach(function (id) {
    if (holder[id].length > 1) add('link', hById[holder[id][0]], 'source ' + id + ' is held by ' + holder[id].length + ' live handovers: ' + holder[id].join(', '));
  });
  E.forEach(function (e) {
    if (e.consumedBy && !hById[e.consumedBy] && !batchIds[e.consumedBy]) add('orphan', null, 'entry ' + (e.txNo || e.id) + ' consumed by a missing handover ' + e.consumedBy);
  });
  // a source and day with two open sets of sales
  var open = Object.create(null);
  E.forEach(function (e) {
    if (e.voided || e.consumedBy) return;
    if (!(Number(e.cashSales || 0) || Number(e.posSales || 0))) return;
    var k = e.sourceType + '|' + e.sourceId + '|' + String(e.date).slice(0, 10), sub = e.submissionId || e.txNo || e.id;
    (open[k] = open[k] || {})[sub] = 1;
  });
  Object.keys(open).forEach(function (k) { var n = Object.keys(open[k]).length; if (n > 1) add('day', null, 'source and day with ' + n + ' open sets of sales: ' + k); });
  // a branch below zero in an approved batch: no cash moved for it, and nothing carries it forward
  readSheet(SHEETS.AREA_BULK_BATCHES).forEach(function (b) {
    if (b.status !== 'deputy_approved') return;
    (b.perLocation || []).forEach(function (p) { if (Number(p.amount || 0) < -0.005) { var dl = getById_(SHEETS.LOCATIONS, p.locationId); add('batch_deficit', { id: b.id, txNo: b.txNo, kind: 'batch', status: b.status, locationId: p.locationId, createdAt: b.createdAt }, (dl ? dl.name : p.locationId) + ': approved batch left this branch below zero', 0, Number(p.amount)); } });
  });
  // banked more than its requests say after a receipt was corrected: for Finance to look at
  H.forEach(function (h) { if (h.kind === 'deposit' && h.status !== 'voided' && !h.partialDeposit && Number(h.overBanked || 0) > 0.005) add('over_banked', h, 'deposit carries ' + h.overBanked + ' more than its requests', 0, Number(h.overBanked)); });
  // stock as it stands today (the owner, 2026-11-04): full and empty never below zero, so full never
  // above the cylinders a branch holds; a unit item never below zero. A break means a movement is
  // missing (a purchase or refill not entered) or wrong
  try {
    if (stockItemsLive_()) {
      var today = todayRiyadh_(), sr = actionInventoryReport_({ dateFrom: today, dateTo: today }, INV_SYSTEM_READER_, null, null, { entries: E });
      if (sr && sr.ok) {
        checked.stockLines = sr.rows.length;
        sr.rows.forEach(function (r) {
          if (r.noOpening || !(Number(r.ending) < -0.0005)) return;
          var l = getById_(SHEETS.LOCATIONS, r.locationId), it = getById_(SHEETS.STOCK_ITEMS, r.stockItemId);
          var kind = r.state === 'full' ? 'stock_full_below_zero' : r.state === 'empty' ? 'stock_empty_below_zero' : 'stock_unit_below_zero';
          issues.push({ kind: kind, id: r.locationId + '|' + r.stockItemId + '|' + (r.state || ''), txNo: '', hKind: '', status: '', locationId: r.locationId, at: today,
            msg: (l ? l.name : r.locationId) + ': ' + (it ? it.name : r.stockItemId) + (r.state ? ' (' + r.state + ')' : '') + ', short by ' + (Math.round(Math.abs(Number(r.ending)) * 1000) / 1000), expected: null, actual: null, gap: null });
        });
      }
    }
  } catch (eS) { console.error('stock health: ' + eS); }
  var byKind = {};
  issues.forEach(function (i) { byKind[i.kind] = (byKind[i.kind] || 0) + 1; });
  return { ok: true, at: new Date().toISOString(), checked: checked, issues: issues, byKind: byKind };
}

function actionCollectionsData_(req, user) {
  var rows = readSheet(SHEETS.HANDOFFS), byId = Object.create(null);
  rows.forEach(function (h) { byId[h.id] = h; });
  var wide = isCompanyWide_(user.role), see = collectionsScope_(user), out = [], dctx = hoDateCtx_();
  // since (2026-12-02, speed): the Collections screen counts a request by its day, so it asks only from the
  // first day it shows (its period or the period it compares with). Requests not banked yet come whatever
  // their day. Collection reports send no since: some of their reports read every request.
  var since = req && /^\d{4}-\d{2}-\d{2}$/.test(String(req.since || '')) ? String(req.since) : '', older = 0;
  rows.forEach(function (h) {
    if (h.kind !== 'cluster_to_collector') return;
    var f = followRequest_(h, byId);
    if (!f) return;
    if (since && hoDay_(dctx, h) < since && (f.stage === 'deposited' || f.stage === 'rejected')) { older++; return; }
    var hops = f.hops, holder = f.holder, stage = f.stage, stageAt = f.stageAt, dep = f.dep, now = f.now, hopShort = f.hopShort;
    if (!see(h, hops, holder)) return;
    var depSeen = dep && (wide || dep.fromUserId === user.id);
    // blind counting: a request still waiting for this collector carries no amount for him (2026-12-06)
    var blindMe = blindReceipt_() && h.status === 'pending' && h.toUserId === user.id;
    if (blindMe) { now = 0; }
    out.push(hoDecorate_(dctx, h, {
      id: h.id, txNo: h.txNo || '', blind: blindMe || undefined, amount: now, sentAmount: blindMe ? 0 : Number(h.amount || 0), originalAmount: h.originalAmount != null ? Number(h.originalAmount) : null,
      shortfall: Math.round((Number(h.shortfall || 0) + hopShort) * 100) / 100, clusterId: clusterIdForHandoff_(h), locationId: h.locationId || null,
      fromUserId: h.fromUserId, toUserId: h.toUserId, status: h.status, createdAt: h.createdAt,
      confirmedAt: h.confirmedAt || null, holder: holder, stage: stage, stageAt: stageAt, hops: hops,
      depositId: dep ? dep.id : null, depositNo: dep ? (dep.txNo || '') : '', depositedAt: dep ? depBankedAt_(dep) : null,
      depositRef: depSeen ? (dep.bankReference || '') : '', reconciled: !!(dep && dep.reconciled),
      depositHasSlip: depSeen ? !!dep.attachmentId : null, depositBy: dep ? dep.fromUserId : null
    }));
  });
  out.sort(function (a, b) { var x = String(a.createdAt), y = String(b.createdAt); return x === y ? 0 : (y < x ? -1 : 1); });
  return since ? { ok: true, requests: out, since: since, olderHidden: older } : { ok: true, requests: out };
}

// ---------- Collection reports (2026-10-15): collectionsData plus what the reports read ----------
// Read-only and additive: the very rows of collectionsData (same scope, same stages, same
// amounts), each with a few more fields of its own handover: the deputy's decision and its
// time, a return, a dispute and how it ended, the version that replaced a returned request,
// receipt corrections (its own and its hops'), and the mix of the takings behind it, read
// from the breakdown it was sent with. Reasons go only to company-wide roles and the
// request's own parties.
function actionCollectionReports_(req, user) {
  var base = actionCollectionsData_(req, user);
  if (!base.ok) return base;
  var byId = Object.create(null);
  readSheet(SHEETS.HANDOFFS).forEach(function (h) { byId[h.id] = h; });
  var wide = isCompanyWide_(user.role);
  function n(b, k) { return Math.round(Number((b || {})[k] || 0) * 100) / 100; }
  base.requests.forEach(function (r) {
    var h = byId[r.id]; if (!h) return;
    var party = wide || h.fromUserId === user.id || h.toUserId === user.id || r.holder === user.id;
    var nx = h.resubmittedAs ? byId[h.resubmittedAs] : null, b = h.breakdown || null;
    r.rp = {
      createdBy: h.createdBy || h.fromUserId || null,
      deputyAt: h.deputyValidatedAt || null, deputyBy: h.deputyValidatedBy || null,
      returnedAt: h.deputyReturnedAt || null, returnedBy: h.deputyReturnedBy || null, returnReason: party ? (h.returnReason || '') : '',
      fixedAt: nx ? nx.createdAt : null, fixedNo: nx ? (nx.txNo || '') : '', superseded: !!h.supersededBy, resubmitOf: h.resubmitOf || null,
      disputedAt: h.disputedAt || null, disputedBy: h.disputedBy || null, disputeNote: party ? (h.disputeNote || '') : '',
      resolvedAt: h.resolvedAt || null, resolvedBy: h.resolvedBy || null, resolutionNote: party ? (h.resolutionNote || '') : '',
      corrections: (h.receiptCorrections || []).map(function (c) { return { at: c.at, by: c.by, fromAmount: c.fromAmount, toAmount: c.toAmount, depositId: c.depositId || null, reason: party ? (c.reason || '') : '' }; }),
      leftDepositId: h.leftDepositId || null,
      hopCorrections: (r.hops || []).reduce(function (a, hp) { var x = byId[hp.id]; return a.concat(((x && x.receiptCorrections) || []).map(function (c) { return { hopId: hp.id, at: c.at, by: c.by, fromAmount: c.fromAmount, toAmount: c.toAmount, reason: party ? (c.reason || '') : '' }; })); }, []),
      // the parts as typed (the client splits them into kinds; no net figure is worked out here)
      mix: b ? { cashSales: Math.round((n(b, 'storeCash') + n(b, 'carCash') + n(b, 'posCash')) * 100) / 100, card: n(b, 'posSales'), credit: n(b, 'creditSales'), transfer: n(b, 'bankTransfers'),
        direct: n(b, 'directDeposit'), other: n(b, 'otherCash'), dFee: n(b, 'deliveryFee'), cFee: n(b, 'creditDeliveryFees'), chFee: n(b, 'channelDeliveryFees'),
        // each deduction as typed, so an export can spell them out (2026-10-21); the VAT and the net as the breakdown holds them
        expense: n(b, 'expenses'), discount: n(b, 'discounts'), cCom: n(b, 'creditCommissions'), chCom: n(b, 'channelCommissions'), cUnpaid: n(b, 'creditDeliveryUnpaid'),
        vat: n(b, 'vatOnDelivery'), net: n(b, 'netCashOwed'), short: n(b, 'shortfall') } : null
    };
    if (r.dateMismatch && r.rp.mix) { var sp = crpSplitByDay_(h, r, byId); if (sp) r.split = sp; }
  });
  return base;
}
// A request that carries entries of more than one sales day (2026-12-02, the owner: "different numbers in every
// screen"): one part per day, so the reports count each line on its own day as the Dashboard and the Sales report
// do. Every earlier day is its entries' own computeNet_; the request's own day takes what is left of the mix,
// the amount sent and the amount now, so the parts add up to the request to the cent and a shortfall stays on it.
var CRP_MIX_KEYS_ = ['cashSales', 'card', 'credit', 'transfer', 'direct', 'other', 'dFee', 'cFee', 'chFee', 'expense', 'discount', 'cCom', 'chCom', 'cUnpaid', 'vat', 'net', 'short'];
function crpMixOfBreakdown_(b) {
  function n(k) { return Math.round(Number((b || {})[k] || 0) * 100) / 100; }
  return { cashSales: Math.round((n('storeCash') + n('carCash') + n('posCash')) * 100) / 100, card: n('posSales'), credit: n('creditSales'), transfer: n('bankTransfers'),
    direct: n('directDeposit'), other: n('otherCash'), dFee: n('deliveryFee'), cFee: n('creditDeliveryFees'), chFee: n('channelDeliveryFees'),
    expense: n('expenses'), discount: n('discounts'), cCom: n('creditCommissions'), chCom: n('channelCommissions'), cUnpaid: n('creditDeliveryUnpaid'),
    vat: n('vatOnDelivery'), net: n('netCashOwed'), short: 0 };
}
function crpSplitByDay_(h, r, byId) {
  var ex = exec_();
  if (!ex.crpEById) { ex.crpEById = Object.create(null); readSheetRO_(SHEETS.ENTRIES).forEach(function (e) { if (e && e.id) ex.crpEById[e.id] = e; }); }
  var eById = ex.crpEById, byDay = Object.create(null), seen = Object.create(null);
  (function walk(x, depth) {
    if (!x || seen[x.id] || depth > HO_DATE_DEPTH_) return; seen[x.id] = 1;
    (x.sourceEntryIds || []).forEach(function (id) { var e = eById[id]; if (e && !e.voided && e.date) (byDay[String(e.date).slice(0, 10)] = byDay[String(e.date).slice(0, 10)] || []).push(e); });
    (x.sourceHandoffIds || []).forEach(function (id) { walk(byId[id], depth + 1); });
  })(h, 0);
  var days = Object.keys(byDay).sort(), own = r.handoffDate;
  if (days.length < 2) return null;
  var c = function (v) { return Math.round(Number(v || 0) * 100); };
  var left = {}; CRP_MIX_KEYS_.forEach(function (k) { left[k] = c(r.rp.mix[k]); });
  var sentLeft = c(r.sentAmount), nowLeft = c(r.amount), parts = [];
  days.forEach(function (d) {
    if (d === own) return;
    var m = crpMixOfBreakdown_(computeNet_(byDay[d]));
    CRP_MIX_KEYS_.forEach(function (k) { left[k] -= c(m[k]); });
    sentLeft -= c(m.net); nowLeft -= c(m.net);
    parts.push({ day: d, sent: m.net, now: m.net, mix: m });
  });
  var mm = {}; CRP_MIX_KEYS_.forEach(function (k) { mm[k] = left[k] / 100; });
  parts.push({ day: own, sent: sentLeft / 100, now: nowLeft / 100, mix: mm });
  return parts;
}

// ---------- Attachments (deposit slips) — private Drive, never public ----------

function depositsFolder_() {
  var p = PropertiesService.getScriptProperties();
  var id = p.getProperty('DEPOSITS_FOLDER_ID');
  var folder = null;
  if (id) {
    try { folder = DriveApp.getFolderById(id); } catch (e) { folder = null; }
  }
  if (!folder) {
    folder = DriveApp.createFolder('BestGas Cash Collection - Deposit Slips');
    p.setProperty('DEPOSITS_FOLDER_ID', folder.getId());
  }
  return folder;
}

// Only photo and PDF types are stored: the type comes back to every viewer
// inside a data: address, so a crafted one must never reach the page.
function slipMime_(mime) {
  var m = String(mime || '').toLowerCase();
  return /^(image\/(jpeg|png|webp|gif|heic|heif)|application\/pdf)$/.test(m) ? m : 'image/jpeg';
}
function saveDepositSlip_(base64, fileName, mime) {
  var bytes = Utilities.base64Decode(base64);
  var blob = Utilities.newBlob(bytes, slipMime_(mime), String(fileName || 'slip.jpg').replace(/[^\w.\-\u0600-\u06FF ]/g, '_').slice(0, 80));
  var file = depositsFolder_().createFile(blob);
  file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  return file.getId();
}

// The receipt of a الموازنة: whoever may read the day it belongs to, and whoever the cash of that day was
// handed to or by. A photo just uploaded is its uploader's to look at before the day is saved.
function receiptReader_(fileId, user, handoffs) {
  var ph = getById_(SHEETS.ENTRY_PHOTOS, fileId);
  if (ph && ph.uploadedBy === user.id) return true;
  var scope = entriesScope_(user), tr = ph && ph.usedBy ? getById_(SHEETS.ENTRIES, ph.usedBy) : null;
  function may(id) {
      var e = getById_(SHEETS.ENTRIES, id); if (!e) return false;
      if (scope(e)) return true;
      for (var n = 0, h = e.consumedBy ? getById_(SHEETS.HANDOFFS, e.consumedBy) : null; h && n < 6; n++) {
        // a receiver who counts blind sees the figures after counting
        if (h.fromUserId === user.id || (h.toUserId === user.id && ['pending_deputy', 'returned', 'voided', 'rejected'].indexOf(h.status) < 0 && blindFor_(h, user) === h)) return true;
        h = h.consumedBy ? getById_(SHEETS.HANDOFFS, h.consumedBy) : null;
      }
      return false;
  }
  // the receipt of a bank transfer belongs to one line
  if (tr && tr.bankTransferPhotoId === fileId && may(tr.id)) return true;
  return handoffs.some(function (d) {
    if (d.attachmentId !== fileId || d.kind !== 'deposit' || d.direct !== true) return false;
    return (d.sourceEntryIds || []).some(may);
  });
}
function actionGetFile_(req, user) {
  if (typeof req.fileId !== 'string' || !req.fileId) return { ok: false, error: 'forbidden' };
  var handoffs = readSheet(SHEETS.HANDOFFS);
  var allowed = handoffs.some(function (h) {
    return h.attachmentId === req.fileId &&
      (user.role === 'admin' || user.role === 'finance' || h.fromUserId === user.id || h.toUserId === user.id);
  }) || receiptReader_(req.fileId, user, handoffs);
  if (!allowed) return { ok: false, error: 'forbidden' };
  var file = DriveApp.getFileById(req.fileId);
  var bytes = file.getBlob().getBytes();
  return { ok: true, base64: Utilities.base64Encode(bytes), mime: file.getMimeType(), name: file.getName() };
}

// ---------- Notifications ----------

function notifyPending_(handoff) {
  var to = getById_(SHEETS.USERS, handoff.toUserId);
  if (handoff.kind === 'cluster_to_collector' && to) {
    // in Arabic whatever the account's language (the user's ask, 2026-10-12)
    var ar = {}; safeOwnKeys_(to).forEach(function (k) { ar[k] = to[k]; }); ar.language = 'ar'; ar.languageChosen = true;
    nmHandoffMail_(ar, 'collector_receive', handoff, { open: 'confirm_receipt', by: handoff.deputyValidatedBy || handoff.createdBy });
    return;
  }
  nmHandoffMail_(to, 'confirm_receipt', handoff, { open: 'confirm_receipt' });
}

function notifyDispute_(handoff) {
  var sent = {};
  readSheet(SHEETS.USERS).filter(function (u) { return (u.role === 'admin' || u.role === 'finance') && nmReach_(u); }).forEach(function (a) {
    if (a.id === handoff.fromUserId || a.id === handoff.toUserId) return;
    sent[a.id] = 1;
    nmHandoffMail_(a, 'disputed', handoff, { by: handoff.disputedBy, open: 'dispute_open' });
  });
  // the person who handed it over hears it too, in their own words
  if (!sent[handoff.fromUserId]) nmHandoffMail_(getById_(SHEETS.USERS, handoff.fromUserId), 'disputed_sender', handoff, { by: handoff.disputedBy });
}

// A shortfall accepted at any one level must not stay visible only to that
// level and to admin — the cluster manager and collector responsible for
// this same cluster are exactly the people who need to know a shortfall
// happened somewhere below them before it reaches (or fails to reach) them,
// so both get emailed alongside every admin/finance account, regardless of
// which of the two handoff kinds (location->cluster or cluster->collector)
// this was.
function escalateShortfall_(handoff, skip) {
  var recipients = {};
  function add(u) { if (nmReach_(u)) recipients[u.id] = u; }

  var clusterId = clusterIdForHandoff_(handoff);
  if (clusterId) {
    var cluster = getById_(SHEETS.CLUSTERS, clusterId);
    if (cluster) add(getById_(SHEETS.USERS, cluster.clusterManagerUserId));
  }
  add(getById_(SHEETS.USERS, collectorForHandoff_(handoff)));
  readSheet(SHEETS.USERS)
    .filter(function (u) { return (u.role === 'admin' || u.role === 'finance') && nmReach_(u); })
    .forEach(add);

  Object.keys(recipients).forEach(function (id) { if (!(skip && skip[id])) nmHandoffMail_(recipients[id], Number(handoff.shortfall) < 0 ? 'overage' : 'shortfall', handoff); });
}

// A handoff sitting 'pending' too long is a real risk (cash held by one
// person, un-acknowledged) that the receiver alone might not notice or
// might be sitting on — same recipient set as a shortfall (that cluster's
// manager + collector, plus every admin/finance account), same
// best-effort email, never blocks anything.
function escalateStaleHandoff_(handoff, hoursOld) {
  var recipients = {};
  function add(u) { if (nmReach_(u)) recipients[u.id] = u; }
  add(getById_(SHEETS.USERS, handoff.toUserId));
  var clusterId = clusterIdForHandoff_(handoff);
  if (clusterId) {
    var cluster = getById_(SHEETS.CLUSTERS, clusterId);
    if (cluster) add(getById_(SHEETS.USERS, cluster.clusterManagerUserId));
  }
  add(getById_(SHEETS.USERS, collectorForHandoff_(handoff)));
  readSheet(SHEETS.USERS)
    .filter(function (u) { return (u.role === 'admin' || u.role === 'finance') && nmReach_(u); })
    .forEach(add);

  Object.keys(recipients).forEach(function (id) { nmHandoffMail_(recipients[id], 'stale', handoff, { hours: hoursOld }); });
}

// A confirmed handoff that's still sitting un-consumed (nobody has batched
// it into the next step up the chain yet) is cash physically held by one
// person with no forward motion — the same real risk as a still-pending
// handoff, just one stage later, and one the aging buckets on the dashboard
// only show passively. Same escalate-once guard (heldEscalatedAt) as
// staleEscalatedAt above, same recipient set, and a 'deposit' is excluded
// since it's the end of the chain by definition, not cash "held" waiting to
// move further.
function escalateHeldTooLong_(handoff, hoursHeld) {
  var recipients = {};
  function add(u) { if (nmReach_(u)) recipients[u.id] = u; }
  add(getById_(SHEETS.USERS, handoff.toUserId));
  var clusterId = clusterIdForHandoff_(handoff);
  if (clusterId) {
    var cluster = getById_(SHEETS.CLUSTERS, clusterId);
    if (cluster) add(getById_(SHEETS.USERS, cluster.clusterManagerUserId));
  }
  add(getById_(SHEETS.USERS, collectorForHandoff_(handoff)));
  readSheet(SHEETS.USERS)
    .filter(function (u) { return (u.role === 'admin' || u.role === 'finance') && nmReach_(u); })
    .forEach(add);

  var holder = getById_(SHEETS.USERS, handoff.toUserId);
  Object.keys(recipients).forEach(function (id) { nmHandoffMail_(recipients[id], 'held', handoff, { hours: hoursHeld }); });
}

// Confirmed-and-still-held handoffs (the same "held" definition used
// everywhere else — status==='confirmed' && !consumedBy) aged past
// heldThresholdHours_(), aged from the moment they were actually confirmed
// (resolvedAt if this came through a dispute, confirmedAt otherwise — same
// rule as actionHeldCashTrend_ in the reporting layer, so the trend chart
// and this alert never disagree about when "holding" started).
// Twenty at a time: each group is stamped against a fresh read, under the lock, and sent after it,
// so a run cut short leaves the rest to the next run.
function alertInGroups_(flag, isDue, send) {
  var sent = 0, group, seen = Object.create(null);
  do {
    group = withCashLock_(function () {
      var rows = readSheet(SHEETS.HANDOFFS).filter(function (h) { return !seen[h.id] && isDue(h); }).slice(0, 20), at = new Date().toISOString();
      rows.forEach(function (h) { h[flag] = at; seen[h.id] = 1; });
      writeRows_(SHEETS.HANDOFFS, rows);
      return rows;
    });
    group.forEach(function (h) { send(h); sent++; });
  } while (group.length);
  return sent;
}
function checkHeldTooLong_() {
  var thresholdMs = heldThresholdHours_() * 3600000;
  var now = Date.now();
  var escalated = 0;
  // its push notifications go out together at the end (Push.gs)
  var pushOpened = pushBatchBegin_();
  try {
    function ageOf(h) { var at = h.resolvedAt || h.confirmedAt; return at ? now - new Date(at).getTime() : -1; }
    escalated += alertInGroups_('heldEscalatedAt', function (h) { return h.status === 'confirmed' && !h.consumedBy && h.kind !== 'deposit' && !h.heldEscalatedAt && ageOf(h) >= thresholdMs; },
      function (h) { escalateHeldTooLong_(h, ageOf(h) / 3600000); });
  } finally { pushBatchEnd_(pushOpened); }
  return escalated;
}

// Meant to run on a daily time trigger (installed via
// actionAdminInstallStaleTrigger_) — also callable on demand via
// actionRunStaleCheck_ for a manual "check now" and for tests. Each stale
// handoff is escalated once (staleEscalatedAt guards against emailing the
// same person daily for the same still-pending handoff). Runs the
// held-too-long check (checkHeldTooLong_) in the same pass, so the one
// existing daily trigger covers both aging alerts — no separate trigger to
// install.
function checkStaleHandoffs_() {
  var thresholdMs = staleThresholdHours_() * 3600000;
  var now = Date.now();
  var escalated = 0;
  // the daily trigger's push notifications, stale and held alike, go out in one batch (Push.gs)
  var pushOpened = pushBatchBegin_();
  try {
    function ageOf(h) { return now - new Date(h.createdAt).getTime(); }
    withCashLock_(function () { healLinks_(); });
    escalated += alertInGroups_('staleEscalatedAt', function (h) { return h.status === 'pending' && !h.staleEscalatedAt && ageOf(h) >= thresholdMs; },
      function (h) { escalateStaleHandoff_(h, ageOf(h) / 3600000); });
    escalated += checkHeldTooLong_();
  } finally { pushBatchEnd_(pushOpened); }
  return escalated;
}

// ---------- Active branches with no transactions on a day (2026-11-25) ----------
// The owner's rule: a branch is active by default; an active branch that posts
// nothing on a day is shown in red, and at 07:00 Riyadh the next morning its
// branch manager, its area manager and head office are mailed. "Posted" means
// any entry of that day at the branch that is not cancelled (a sale, a payment,
// an expense, a line in an area batch still with the deputy). An inactive branch
// is never named, nor a branch added after the day.
var MISSING_MAIL_FLAG_ = 'MISSING_ENTRIES_MAILED';
var MISSING_HQ_ROLES_ = ['admin', 'finance', 'operations_manager', 'deputy_operations_manager'];
function riyadhDayOf_(d) { return Utilities.formatDate(d, 'Asia/Riyadh', 'yyyy-MM-dd'); }
function yesterdayRiyadh_() { return riyadhDayOf_(new Date(Date.now() - 864e5)); }
// Speed (2026-11-29): a past day's list hardly changes, so it is worked out once and kept 15 minutes, keyed on
// the day and the versions of the branches, stores and areas (a branch switched off shows at once); a late
// entry for that day shows within the 15 minutes. Today is always worked out fresh.
// The kept list of a past day is dropped as soon as an entry of that day is written: most days are entered the next
// morning, and a branch that has just entered must not be named as missing for the quarter of an hour it is kept
function missingTouch_(rows) {
  var seen = Object.create(null), today = todayRiyadh_();
  (rows || []).forEach(function (e) { var d = e && String(e.date || ''); if (d && d < today) seen[d] = true; });
  Object.keys(seen).forEach(function (d) { try { CacheService.getScriptCache().put('mxg_' + d, Utilities.getUuid(), 21600); } catch (e) { /* the cache is a convenience */ } });
}
function missingEntryRows_(date) {
  if (String(date) >= todayRiyadh_()) return missingEntryRowsFresh_(date);
  var cache = null, key = null;
  try {
    cache = CacheService.getScriptCache();
    key = 'mxb_' + date + '_' + [SHEETS.LOCATIONS, SHEETS.STORES, SHEETS.CLUSTERS].map(version_).join('.') + '_' + (cache.get('mxg_' + date) || '');
    var hit = cacheGetBig_(cache, key);
    if (hit) return JSON.parse(hit);
  } catch (e) { key = null; }
  var rows = missingEntryRowsFresh_(date);
  if (key) { try { cachePutBig_(cache, key, JSON.stringify(rows), 900); } catch (e) { /* the cache is a convenience */ } }
  return rows;
}
function missingEntryRowsFresh_(date) {
  var has = Object.create(null), areas = Object.create(null), mgr = Object.create(null);
  readSheet(SHEETS.ENTRIES).forEach(function (e) { if (!e.voided && String(e.date) === date && e.locationId) has[e.locationId] = true; });
  readSheet(SHEETS.CLUSTERS).forEach(function (c) { areas[c.id] = c; });
  readSheet(SHEETS.STORES).forEach(function (s) { if (s.locationId && s.storeManagerUserId && !mgr[s.locationId]) mgr[s.locationId] = s.storeManagerUserId; });
  return readSheet(SHEETS.LOCATIONS).filter(function (l) {
    if (l.active === false || has[l.id]) return false;
    if (l.createdAt) { var made = new Date(l.createdAt); if (!isNaN(made.getTime()) && riyadhDayOf_(made) > date) return false; }
    return true;
  }).map(function (l) {
    var a = areas[l.clusterId] || null;
    return { locationId: l.id, code: l.code || '', name: l.name || '', city: l.city || '', clusterId: l.clusterId || '', areaName: a ? a.name || '' : '',
      areaManagerUserId: a ? a.clusterManagerUserId || '' : '', branchManagerUserId: mgr[l.id] || '' };
  }).sort(function (x, y) { return (x.city + x.areaName + x.name).localeCompare(y.city + y.areaName + y.name); });
}
// the rows one person may see: head office all, an area manager his areas, a branch manager his branch
function missingRowsFor_(user, rows) {
  if (isCompanyWide_(user.role)) return rows;
  if (user.role === 'cluster_manager') return rows.filter(function (r) { return r.areaManagerUserId === user.id || clusterManagerOwnsCluster_(user.id, r.clusterId); });
  if (user.role === 'store_manager') return rows.filter(function (r) { return r.branchManagerUserId === user.id; });
  return [];
}
// read-only: the active branches with nothing posted on a day (default yesterday)
function actionMissingEntryBranches_(req, user) {
  var date = String(req.date || yesterdayRiyadh_());
  if (!invDateOk_(date)) return { ok: false, error: 'invalid_date' };
  if (date > todayRiyadh_()) return { ok: false, error: 'future_date' };
  return { ok: true, date: date, branches: missingRowsFor_(user, missingEntryRows_(date)).map(function (r) {
    return { locationId: r.locationId, code: r.code, name: r.name, city: r.city, clusterId: r.clusterId, areaName: r.areaName };
  }), partial: missingRowsFor_(user, branchDayPartial_(date)).map(function (r) { return { locationId: r.locationId, name: r.name, city: r.city, missing: r.missing }; }) };
}
// the branches entered on the page with a store or a car left out, under the main list
function missingPartHtml_(part, esc) {
  if (!part.length) return '';
  return '<h3 style="margin:18px 0 6px;color:#8F5A0C">متاجر وسيارات لم تُدخل · Stores and cars not entered</h3>' + part.map(function (r) {
    return '<p style="margin:0 0 6px"><b>' + esc(r.name) + '</b>: ' + esc(missingPartNames_(r)) + '</p>'; }).join('');
}
function missingPartNames_(r) {
  return r.missing.map(function (u) { if (u.type === 'store') return 'المتجر · Store'; var c = getById_(SHEETS.CARS, u.id); return (c && c.label) || u.id; }).join('، ');
}
function missingEntriesMail_(date, list, title, part) {
  part = part || [];
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var html = '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;color:#1f2a22;max-width:760px">' +
    '<h2 style="margin:0 0 6px;color:#b3261e">فروع بلا معاملات يوم ' + esc(date) + ' · Branches with no transactions on ' + esc(date) + '</h2>' +
    '<p style="margin:0 0 12px;color:#55606a">' + esc(title) + '</p>' +
    '<p style="margin:0 0 14px">لم يُسجَّل أي إدخال في هذه الفروع النشطة لذلك اليوم. · Nothing was entered for these active branches that day.</p>' +
    '<table cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:13px">' +
    '<tr style="background:#4D6D51;color:#fff"><th align="right">الفرع · Branch</th><th align="right">المنطقة · Area</th><th align="right">المدينة · City</th></tr>' +
    list.map(function (r, i) { return '<tr style="background:' + (i % 2 ? '#f6f4ee' : '#fff') + '"><td style="color:#b3261e;font-weight:700">' + esc(r.name) + (r.code ? ' <span style="color:#55606a;font-weight:400">' + esc(r.code) + '</span>' : '') + '</td><td>' + esc(r.areaName) + '</td><td>' + esc(r.city) + '</td></tr>'; }).join('') +
    '</table>' + missingPartHtml_(part, esc) + '</div>';
  var text = 'Branches with no transactions on ' + date + ' (' + title + ')\n' + list.map(function (r) { return r.name + (r.areaName ? ' - ' + r.areaName : ''); }).join('\n') +
    (part.length ? '\nStores and cars not entered\n' + part.map(function (r) { return r.name + ': ' + missingPartNames_(r); }).join('\n') : '');
  return { subject: 'فروع بلا معاملات ' + date + ' · No transactions ' + date + ' (' + (list.length + part.length) + ')', text: text, html: html };
}
// date: the day checked. force: send again even if that day was already mailed (admin's "send now").
function missingEntriesDigest_(date, force) {
  date = String(date || yesterdayRiyadh_());
  var props = PropertiesService.getScriptProperties();
  if (!force && props.getProperty(MISSING_MAIL_FLAG_) === date) return { ok: true, skipped: 'already_sent', date: date };
  var parts = branchDayPartial_(date);
  var rows = missingEntryRowsFresh_(date);   // the mail always reads the day afresh
  // claimed before sending: a second run (a retried trigger) must not mail twice
  props.setProperty(MISSING_MAIL_FLAG_, date);
  if (!rows.length && !parts.length) { logAudit_('missing_entries_digest', 'system', date + ': every active branch posted'); return { ok: true, date: date, sent: 0, rows: rows }; }
  var sent = 0, failed = 0;
  readSheet(SHEETS.USERS).forEach(function (u) {
    if (u.active === false || !u.email) return;
    var list, title;
    if (MISSING_HQ_ROLES_.indexOf(u.role) >= 0) { list = rows; title = 'كل الفروع · All branches'; }
    else if (u.role === 'cluster_manager') { list = missingRowsFor_(u, rows); title = 'فروع منطقتك · Your branches'; }
    else if (u.role === 'store_manager') { list = missingRowsFor_(u, rows); title = 'فرعك · Your branch'; }
    var part = !list ? [] : MISSING_HQ_ROLES_.indexOf(u.role) >= 0 ? parts : missingRowsFor_(u, parts);
    if (!list || !(list.length || part.length)) return;
    var m = missingEntriesMail_(date, list, title, part);
    try { if (sendMail_(u.email, m.subject, m.text, m.html) !== 'none') sent++; } catch (eM) { failed++; console.error('missing entries mail: ' + eM); }
  });
  logAudit_('missing_entries_digest', 'system', date + ': ' + rows.length + ' branches, ' + sent + ' mails' + (failed ? ', ' + failed + ' failed' : ''));
  return { ok: true, date: date, sent: sent, failed: failed, rows: rows };
}
// the daily trigger, 07:00 Riyadh: yesterday's branches
function missingEntriesDaily_() { try { missingEntriesDigest_(yesterdayRiyadh_(), false); } catch (e) { console.error('missing entries digest: ' + e); } }
// Admin → Settings: run it now for a day (sent again even if that day was mailed)
function actionRunMissingEntriesCheck_(req, user) {
  requireManager_(user);
  var date = String(req.date || yesterdayRiyadh_());
  if (!invDateOk_(date) || date > todayRiyadh_()) return { ok: false, error: 'invalid_date' };
  var res = missingEntriesDigest_(date, true);
  logAudit_('run_missing_entries_check', user.id, date);
  return { ok: true, date: date, branches: res.rows.length, sent: res.sent || 0 };
}

function actionRunStaleCheck_(req, user) {
  requireAdminOrFinance_(user);
  var beforeHeld = readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.heldEscalatedAt; }).length;
  var beforeStale = readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.staleEscalatedAt; }).length;
  var escalated = checkStaleHandoffs_();
  var afterHeld = readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.heldEscalatedAt; }).length;
  var afterStale = readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.staleEscalatedAt; }).length;
  logAudit_('run_stale_check', user.id, escalated + ' escalated');
  return { ok: true, escalated: escalated, staleEscalated: afterStale - beforeStale, heldEscalated: afterHeld - beforeHeld };
}

function actionAdminInstallStaleTrigger_(req, user) {
  requireManager_(user);
  var already = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'checkStaleHandoffs_'; });
  if (already) return { ok: true, alreadyInstalled: true };
  ScriptApp.newTrigger('checkStaleHandoffs_').timeBased().everyDays(1).atHour(6).create();
  logAudit_('admin_install_stale_trigger', user.id, null);
  return { ok: true, alreadyInstalled: false };
}

// ---------- Dashboard ----------

function actionDashboard_(req, user) {
  var handoffs = readSheet(SHEETS.HANDOFFS).filter(function (h) { return inActiveArea_(user, h); });
  var pendingForMe = handoffs.filter(function (h) {
    if (h.status === 'pending' && h.toUserId === user.id) return true;
    return isAreaApprover_(user) && h.status === 'pending_deputy';
  });
  var heldByMe = handoffs.filter(function (h) { return h.status === 'confirmed' && h.toUserId === user.id && !h.consumedBy; });
  var disputedInvolvingMe = handoffs.filter(function (h) {
    return h.status === 'disputed' && (h.toUserId === user.id || h.fromUserId === user.id);
  });
  var heldAmount = heldByMe.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0);

  var result = {
    ok: true,
    pendingForMe: pendingForMe,
    heldByMe: heldByMe,
    heldAmount: heldAmount,
    disputedInvolvingMe: disputedInvolvingMe
  };

  if (isCompanyWide_(user.role)) {
    // the company figures follow the dashboard's period and place (filterHandoffs_)
    handoffs = filterHandoffs_(handoffs, req, readSheetRO_(SHEETS.HANDOFFS));
    var allHeld = handoffs.filter(function (h) { return h.status === 'confirmed' && !h.consumedBy; });
    var byHolder = {};
    allHeld.forEach(function (h) { byHolder[h.toUserId] = (byHolder[h.toUserId] || 0) + Number(h.amount || 0); });
    result.companyHeldByHolder = byHolder;
    result.companyOutstanding = allHeld.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0);
    result.openDisputes = handoffs.filter(function (h) { return h.status === 'disputed'; });
  }
  return result;
}

// ---------- Everything waiting on the signed-in person (2026-10-05) ----------
// One read-only list for the welcome popup, the bell and the home hero. Each
// item points at a screen that already exists and is scoped exactly like it:
// a person is told only about what they may act on. Nothing is written.
// kind order below is the order the client lists them in.
var PENDING_KINDS_ = ['confirm_receipt', 'deputy_validate', 'deputy_batch', 'returned_fix', 'batch_rejected',
  'send_ready', 'car_handover', 'dispute_open', 'diff_approve', 'second_approval', 'deposit_due', 'deposit_confirm', 'purchases_due', 'count_approve', 'count_recount', 'transfer_approve', 'transfer_receive', 'transfer_rejected', 'stock_short', 'risk_high',
  'quote_approve', 'contract_approve', 'quote_returned', 'contract_returned', 'contract_renewal', 'credit_over_limit'];
function actionMyPendingActions_(req, user) {
  var items = [];
  function add(kind, o) { o.kind = kind; items.push(o); }
  var handoffs = readSheet(SHEETS.HANDOFFS).filter(function (h) { return inActiveArea_(user, h); });
  var isMoney = user.role === 'admin' || user.role === 'finance';
  var users = readSheet(SHEETS.USERS);
  var activeDeputy = users.some(function (u) { return isAreaApprover_(u) && u.active !== false; });
  var isDeputy = isAreaApprover_(user) || (user.role === 'admin' && !activeDeputy);
  // area batches follow their own row of the admin's table (deputy_approve)
  var activeBatchDeputy = users.some(function (u) { return isBatchApprover_(u) && u.active !== false; });
  var isBatchDeputy = isBatchApprover_(user) || (user.role === 'admin' && !activeBatchDeputy);
  var clusters = readSheet(SHEETS.CLUSTERS);

  handoffs.forEach(function (h) {
    if (h.status === 'pending' && h.toUserId === user.id) {
      if (!h.diffRequest) add('confirm_receipt', { count: 1, amount: blindReceipt_() ? null : Number(h.amount || 0), refId: h.id, locationId: h.locationId || null, since: h.createdAt });
    }
    if (isDeputy && h.kind === 'cluster_to_collector' && h.status === 'pending_deputy' && !deputyHandoffGuard_(h, user)) {
      add('deputy_validate', { count: 1, amount: Number(h.amount || 0), refId: h.id, locationId: h.locationId || null, since: h.createdAt });
    }
    if (h.kind === 'cluster_to_collector' && h.status === 'returned' && h.fromUserId === user.id &&
        !h.resubmittedAs && !h.supersededBy && h.locationId) {
      var cl = clusters.filter(function (c) { return c.id === h.clusterId; })[0];
      if (cl && !resendError_(h, cl, user)) add('returned_fix', { count: 1, amount: Number(h.amount || 0), refId: h.id, locationId: h.locationId, since: h.deputyReturnedAt || h.createdAt });
    }
    if (isMoney && h.status === 'disputed' && h.fromUserId !== user.id && h.toUserId !== user.id && h.disputedBy !== user.id) {
      add('dispute_open', { count: 1, amount: Number(h.amount || 0), refId: h.id, locationId: h.locationId || null, since: h.disputedAt || h.createdAt });
    }
    if (isMoney && h.status === 'pending' && h.diffRequest && h.fromUserId !== user.id && h.toUserId !== user.id && h.createdBy !== user.id) {
      add('diff_approve', { count: 1, amount: Number(h.diffRequest.received || 0), refId: h.id, locationId: h.locationId || null, since: h.diffRequest.at });
    }
    if (isMoney && h.requiresSecondApproval && !h.secondApprovedBy && h.confirmedBy !== user.id && h.resolvedBy !== user.id) {
      add('second_approval', { count: 1, amount: Number(h.amount || 0), refId: h.id, locationId: h.locationId || null, since: h.confirmedAt || h.createdAt });
    }
  });

  var batches = readSheet(SHEETS.AREA_BULK_BATCHES);
  batches.forEach(function (b) {
    var net = Number((b.breakdown || {}).netCashOwed || 0);
    if (isBatchDeputy && (b.status === 'pending_deputy' || b.status === 'approving') && b.uploadedBy !== user.id) {
      add('deputy_batch', { count: 1, amount: net, refId: b.id, since: b.createdAt });
    }
    if (b.status === 'deputy_rejected' && b.uploadedBy === user.id) {
      if (user.role !== 'cluster_manager' || !activeAreaOf_(user.id) || b.clusterId === activeAreaOf_(user.id)) add('batch_rejected', { count: 1, amount: net, refId: b.id, since: b.deputyActedAt || b.createdAt });
    }
  });

  // today's purchases, and days put off, not answered yet
  var purchToday = todayRiyadh_();
  if ((user.role === 'store_manager' || user.role === 'cluster_manager') && purchaseGateOn_(user, purchToday)) {
    var mineB = invBranches_(user) || [], pix = purchaseIndex_(), due = Object.create(null);
    Object.keys(pix.recs).forEach(function (k) { var r = pix.recs[k]; if (r.status === 'deferred' && mineB.indexOf(r.locationId) >= 0 && !pix.moved[k]) due[k] = 1; });
    mineB.forEach(function (id) { if (!purchaseDayState_(pix, id, purchToday).done) due[id + '|' + purchToday] = 1; });
    var dueKeys = Object.keys(due).sort(function (a, b) { return a.slice(a.indexOf('|')).localeCompare(b.slice(b.indexOf('|'))); });
    if (dueKeys.length) add('purchases_due', { count: dueKeys.length, amount: 0, refId: dueKeys[0], since: purchToday });
  }

  // transfers of cars and machines (2027-01-02)
  trqPending_(user, add);

  // physical counts waiting for this person's approval (2026-11-04)
  if (['admin', 'finance', 'cluster_manager', 'operations_manager', 'deputy_operations_manager'].indexOf(user.role) >= 0) {
    var cw = readSheet(SHEETS.STOCK_COUNTS).filter(function (c) { return hasOwn_(COUNT_STEPS_, c.status) && !countStepError_(c, user); });
    if (cw.length) add('count_approve', { count: cw.length, amount: 0, refId: cw[0].id, since: cw[0].submittedAt });
  }
  // a count an approver sent back to be counted again waits on the one who counted it (2026-11-06)
  if (COUNT_ROLES_[user.role]) {
    var rb = readSheet(SHEETS.STOCK_COUNTS).filter(function (c) { return c.status === 'open' && c.recounts && c.openedBy === user.id; });
    if (rb.length) add('count_recount', { count: rb.length, amount: 0, refId: rb[0].id, since: rb[0].recountAt || rb[0].openedAt });
  }
  // cash ready to pass up: confirmed handovers held, and the person's own open entries
  var entries = null;
  function openEntries_() {
    // read only (computeNet_, dates): the request's shared parse, as the stock check below (2026-12-02, speed)
    if (!entries) entries = readSheetRO_(SHEETS.ENTRIES).filter(function (e) { return !e.consumedBy && !e.voided; });
    return entries;
  }
  function ready_(held, own) {
    var amount = held.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0) + (own.length ? computeNet_(own).netCashOwed : 0);
    var since = held.map(function (h) { return h.confirmedAt || h.createdAt; }).concat(own.map(function (e) { return e.createdAt; })).filter(Boolean).sort()[0];
    return { count: held.length + own.length, amount: amount, since: since };
  }
  if (user.role === 'cluster_manager') {
    var myLocs = {};
    readSheet(SHEETS.LOCATIONS).forEach(function (l) {
      if (clusterManagerOwnsCluster_(user.id, l.clusterId)) myLocs[l.id] = true;
    });
    var heldC = handoffs.filter(function (h) { return h.kind === 'location_to_cluster' && h.status === 'confirmed' && h.toUserId === user.id && !h.consumedBy && inActiveArea_(user, h); });
    var ownC = openEntries_().filter(function (e) { return e.enteredBy === user.id && myLocs[e.locationId]; });
    var locReady = {};
    heldC.forEach(function (h) { locReady[h.locationId] = (locReady[h.locationId] || 0) + Number(h.amount || 0); });
    var ownBy = {}; ownC.forEach(function (e) { (ownBy[e.locationId] = ownBy[e.locationId] || []).push(e); });
    Object.keys(ownBy).forEach(function (k) { locReady[k] = (locReady[k] || 0) + Number(computeNet_(ownBy[k]).netCashOwed || 0); });
    var readyLocs = Object.keys(locReady).filter(function (k) { return locReady[k] > 0.005; });
    if (readyLocs.length) {
      var rc = ready_(heldC.filter(function (h) { return locReady[h.locationId] > 0.005; }), ownC.filter(function (e) { return locReady[e.locationId] > 0.005; }));
      rc.amount = readyLocs.reduce(function (s, k) { return s + locReady[k]; }, 0);
      add('send_ready', rc);
    }
  } else if (user.role === 'store_manager') {
    var posMap = posById_();
    var heldS = handoffs.filter(function (h) { return h.kind === 'car_to_location' && h.status === 'confirmed' && h.toUserId === user.id && !h.consumedBy; });
    var ownS = openEntries_().filter(function (e) { return e.enteredBy === user.id && (e.branchDay === true || !entryCarId_(e, posMap)); });
    var rs = ready_(heldS, ownS);
    if (rs.count && rs.amount > 0) add('send_ready', rs);
  } else if (user.role === 'driver') {
    var myCars = {};
    readSheet(SHEETS.CARS).forEach(function (c) { myCars[c.id] = c; });
    var pm = posById_();
    // what the area manager entered for the car is his cash, not the driver's (createCarHandoff_ leaves it out too)
    var ownD = openEntries_().filter(function (e) { if (areaManagersEntryAt_(e)) return false; var cid = entryCarId_(e, pm); return cid && myCars[cid] && trailAt_(myCars[cid], e.date).driverUserId === user.id; });
    if (ownD.length) {
      var net = computeNet_(ownD).netCashOwed;
      if (net > 0) add('car_handover', { count: ownD.length, amount: net, since: ownD.map(function (e) { return e.createdAt; }).filter(Boolean).sort()[0] });
    }
  } else if (user.role === 'collector') {
    var heldK = handoffs.filter(function (h) { return h.kind !== 'deposit' && h.status === 'confirmed' && h.toUserId === user.id && !h.consumedBy; });
    if (heldK.length) add('deposit_due', {
      count: heldK.length,
      amount: Math.round((heldK.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0) - collectorCredit_(user.id)) * 100) / 100,
      since: heldK.map(function (h) { return h.confirmedAt || h.createdAt; }).filter(Boolean).sort()[0]
    });
  }

  if (user.role === 'admin' || DEP_CONFIRM_ROLES_.indexOf(user.role) >= 0) {
    var toConf = readSheet(SHEETS.HANDOFFS).filter(function (d) { return d && d.kind === 'deposit' && d.acct && d.acct.status === 'pending' && d.status === 'completed' && depCanConfirm_(d, user) && (user.role !== 'admin' || !(d.acct.ids || []).length); });
    if (toConf.length) add('deposit_confirm', { count: toConf.length, amount: toConf.reduce(function (s, d) { return s + Number(d.amount || 0); }, 0), refId: 'all', since: toConf.map(function (d) { return d.createdAt; }).sort()[0] });
  }
  if (isMoney && can_(user, 'risk_view')) {
    var risks = readSheet(SHEETS.RISK_ITEMS).filter(function (r) { return r.severity === 'high' && r.status === 'open'; });
    if (risks.length) add('risk_high', { count: risks.length, since: risks.map(function (r) { return r.createdAt; }).filter(Boolean).sort()[0] });
  }
  // sales saved without stock: the branch manager, the area manager, admin and
  // finance, until a stock move covers the line (2026-10-18). Never breaks the list.
  if (isMoney || user.role === 'cluster_manager' || user.role === 'store_manager') {
    try { stockShortPending_(user).forEach(function (o) { add('stock_short', o); }); } catch (x) { console.error('stock_short pending: ' + x); }
  }

  // the company's cash not yet deposited, now and from every day, for the bar on every screen
  // (2026-12-02, the owner: "always highlight the remaining cash not deposited"). Since 2026-12-06 it is the
  // Dashboard's own count (entryCohort_, every live entry followed to the bank), so the header and the
  // Dashboard's "remaining" for all days are the same figure to the cent; before, the header summed the
  // handovers by holder and dropped people whose open days netted below zero, and the two differed.
  // amount = net - deposited - settled = the stages + short (received less than declared at a handover).
  var remaining = null;
  if (isMoney || isCompanyWide_(user.role)) {
    try {
      var rc = CacheService.getScriptCache(), rk = 'remCoh|' + dataVersion_(), rHit = rc.get(rk);
      if (rHit) remaining = JSON.parse(rHit);
      else {
        var coh = entryCohort_(readSheetRO_(SHEETS.ENTRIES)).totals, sg = coh.stages || {};
        var oldest = '';
        handoffs.forEach(function (h) {
          if (h.kind === 'deposit' || h.status !== 'confirmed' || h.consumedBy) return;
          var d = h.confirmedAt || h.createdAt || ''; if (d && (!oldest || d < oldest)) oldest = d;
        });
        var r2 = function (v) { return Math.round(Number(v || 0) * 100) / 100; };
        remaining = { amount: r2(coh.remaining), notHanded: r2(sg.notHanded), inBatch: 0, transit: r2(Number(sg.carBranch || 0) + Number(sg.branchArea || 0) + Number(sg.onway || 0) + Number(sg.deputy || 0)),
          held: r2(sg.held), oldestHeld: oldest || null,
          stages: { entered: r2(sg.notHanded), branch: r2(sg.carBranch), area: r2(sg.branchArea), deputy: r2(sg.deputy), collectorWay: r2(sg.onway), collector: r2(sg.held), short: r2(coh.short) } };
        // collectors' open deposit credit (2026-12-10, the owner: its own line under Remaining). A part or over
        // deposit banks money tied to no request yet (overDeposit.by); it closes requests at the collector's next
        // deposit. Remaining still counts those requests, so the bank already holds this much of it.
        var cBy = Object.create(null);
        readSheetRO_(SHEETS.HANDOFFS).forEach(function (d) {
          if (d && d.kind === 'deposit' && d.status !== 'voided' && d.overDeposit) cBy[d.fromUserId] = (cBy[d.fromUserId] || 0) + Number(d.overDeposit.by || 0);
        });
        var credit = 0, creditBy = [];
        Object.keys(cBy).forEach(function (u) { var v = r2(cBy[u]); if (Math.abs(v) > 0.004) { credit += v; creditBy.push({ userId: u, amount: v }); } });
        creditBy.sort(function (x, y) { return y.amount - x.amount; });
        remaining.credit = r2(credit); remaining.creditBy = creditBy; remaining.toBank = r2(remaining.amount - credit);
        try { rc.put(rk, JSON.stringify(remaining), 600); } catch (eC) { /* too big or no cache: fine */ }
      }
    } catch (x) { console.error('remaining: ' + x); }
  }

  // quotations, contracts and credit limits (Contracts.gs)
  try { qtPendingItems_(user, add); } catch (eQt) { console.error('quotations pending: ' + eQt); }
  items.sort(function (a, b) {
    var k = PENDING_KINDS_.indexOf(a.kind) - PENDING_KINDS_.indexOf(b.kind);
    if (k) return k;
    return new Date(a.since || 0) - new Date(b.since || 0);
  });
  return remaining ? { ok: true, items: items, total: items.length, remaining: remaining } : { ok: true, items: items, total: items.length };
}

// ---------- Every entry's journey (2026-10-05) ----------
// One read-only walk over the links the records already carry, so a person can
// open an entry, a handover or an area batch and see its whole path as steps:
// who did what and when, the reason where it was returned, disputed or
// cancelled, and what it is waiting for now. Nothing is stored for it.
//   entry -> consumedBy (a handover or a batch) -> that handover's consumedBy ...
//   handover -> sourceEntryIds / sourceHandoffIds (down), consumedBy (up)
//   area request versions -> resubmitOf / resubmittedAs
//   batch -> history, entryIds, resultHandoffIds
//   deposit -> reconciled / reconciledAt / reconciledLineId
// A step is { k, st: done | bad | wait, at, by, byName, to, toName, amount, short,
// ref, reason, note, rev, loc }. A step is a person's action (done), a refusal
// (bad: returned, disputed, rejected, cancelled) or what comes next (wait).
// Scope is the screens' own: a person gets the journey of what they may already
// see (listEntries / listHandoffs / listAreaBulkBatches), and a step that belongs
// to a handover they are not part of keeps its actor and time but loses its figures.
var JR_MAX_DEPTH_ = 12;
var JR_MAX_SOURCES_ = 8;

function jrCtx_(user) {
  var c = { user: user, hById: Object.create(null), eById: Object.create(null), bById: Object.create(null), uById: Object.create(null),
    locById: Object.create(null), clusterById: Object.create(null), storeByLoc: Object.create(null), carById: Object.create(null),
    byEntry: Object.create(null), bySource: Object.create(null), siblings: Object.create(null), memo: Object.create(null), lines: null, posMap: null,
    myLocs: Object.create(null), myStore: null, handoffs: readSheetRO_(SHEETS.HANDOFFS), entries: readSheetRO_(SHEETS.ENTRIES) }; // lookups only
  c.handoffs.forEach(function (h) {
    c.hById[h.id] = h;
    if (h.kind !== 'deposit' || h.direct) (h.sourceEntryIds || []).forEach(function (id) { (c.byEntry[id] = c.byEntry[id] || []).push(h); });
    (h.sourceHandoffIds || []).forEach(function (id) { (c.bySource[id] = c.bySource[id] || []).push(h); });
  });
  c.entries.forEach(function (e) {
    c.eById[e.id] = e;
    if (e.submissionId) (c.siblings[e.submissionId] = c.siblings[e.submissionId] || []).push(e);
  });
  readSheet(SHEETS.AREA_BULK_BATCHES).forEach(function (b) { c.bById[b.id] = b; });
  readSheet(SHEETS.USERS).forEach(function (u) { c.uById[u.id] = u; });
  readSheet(SHEETS.LOCATIONS).forEach(function (l) { c.locById[l.id] = l; });
  readSheet(SHEETS.CLUSTERS).forEach(function (cl) { c.clusterById[cl.id] = cl; });
  readSheet(SHEETS.STORES).forEach(function (s) { c.storeByLoc[s.locationId] = s; });
  readSheet(SHEETS.CARS).forEach(function (car) { c.carById[car.id] = car; });
  if (user.role === 'cluster_manager') {
    Object.keys(c.locById).forEach(function (id) {
      var cl = c.clusterById[c.locById[id].clusterId];
      if (cl && clusterManagerOwnsCluster_(user.id, cl.id)) c.myLocs[id] = true;
    });
  } else if (user.role === 'store_manager') {
    c.myStore = storeOfManager_(user.id);
  }
  return c;
}
function jrName_(c, id) { var u = id ? c.uById[id] : null; return u ? u.name : ''; }
function jrVisibleEntry_(c, e) { return (c.seeEntry = c.seeEntry || entriesScope_(c.user))(e); }
function jrVisibleHandoff_(c, h) { return isCompanyWide_(c.user.role) || h.fromUserId === c.user.id || h.toUserId === c.user.id || (c.seeHandoff = c.seeHandoff || handoffsScope_(c.user))(h); }
function jrVisibleBatch_(c, b) {
  if (c.user.role === 'cluster_manager') return b.uploadedBy === c.user.id;
  return c.user.role === 'deputy_operations_manager' || isCompanyWide_(c.user.role);
}
function jrStep_(c, k, st, o) {
  var s = { k: k, st: st };
  o = o || {};
  Object.keys(o).forEach(function (key) { if (o[key] != null && o[key] !== '') s[key] = o[key]; });
  if (s.by) s.byName = jrName_(c, s.by);
  if (s.to) s.toName = jrName_(c, s.to);
  return s;
}
function jrLatest_(c, h) {
  var n = 0;
  while (h.resubmittedAs && c.hById[h.resubmittedAs] && n++ < 20) h = c.hById[h.resubmittedAs];
  return h;
}
// an area request's versions, oldest first, ending at h
function jrVersions_(c, h) {
  var list = [h], seen = {}, cur = h;
  seen[h.id] = true;
  while (cur.resubmitOf && c.hById[cur.resubmitOf] && !seen[cur.resubmitOf]) {
    cur = c.hById[cur.resubmitOf]; seen[cur.id] = true; list.unshift(cur);
  }
  return list;
}
function jrMatchSteps_(c, dep) {
  if (dep.status === 'voided') return [jrStep_(c, 'voided', 'bad', { at: dep.voidedAt, by: dep.voidedBy, reason: dep.voidReason })];
  if (dep.reconciled) {
    if (!c.lines) { c.lines = Object.create(null); readSheet(SHEETS.BANK_LINES).forEach(function (l) { c.lines[l.id] = l; }); }
    var line = dep.reconciledLineId ? c.lines[dep.reconciledLineId] : null;
    return [jrStep_(c, 'matched', 'done', { at: dep.reconciledAt, by: line ? line.matchedBy : null })];
  }
  return [jrStep_(c, 'match_wait', 'wait', {})];
}
// the steps of one handover on its own
function jrHandoffSteps_(c, h, o) {
  o = o || {};
  var vis = jrVisibleHandoff_(c, h) && !(blindReceipt_() && h.status === 'pending' && h.toUserId === c.user.id), steps = []; // blind counting (2026-12-06)
  var declared = h.originalAmount != null ? h.originalAmount : h.amount;
  if (h.kind === 'deposit') {
    steps.push(jrStep_(c, h.direct ? 'direct_deposit' : 'deposited', 'done', { at: depBankedAt_(h), by: h.fromUserId,
      amount: vis ? h.amount : null, ref: vis ? h.bankReference : null, loc: h.locationId }));
    return steps.concat(jrMatchSteps_(c, h));
  }
  var sentKey = { car_to_location: 'car_sent', location_to_cluster: 'branch_sent', collector_to_collector: 'collector_sent' }[h.kind] || 'area_sent';
  if (!h.viaBulkBatch) {
    if (o.resent) steps.push(jrStep_(c, 'area_resent', 'done', { at: h.createdAt, by: h.fromUserId, rev: h.revision, note: h.correctionNote, amount: vis ? declared : null, loc: h.locationId }));
    else steps.push(jrStep_(c, sentKey, 'done', { at: h.createdAt, by: h.fromUserId, to: h.toUserId, amount: vis ? declared : null, loc: h.locationId }));
  }
  if (h.kind === 'cluster_to_collector' && !h.viaBulkBatch) {
    if (h.status === 'pending_deputy') { steps.push(jrStep_(c, 'deputy_wait', 'wait', {})); return steps; }
    if (h.status === 'returned') {
      steps.push(jrStep_(c, 'deputy_returned', 'bad', { at: h.deputyReturnedAt, by: h.deputyReturnedBy, reason: h.returnReason }));
      if (h.supersededBy && !h.resubmittedAs) steps.push(jrStep_(c, 'superseded', 'done', {}));
      else if (!h.resubmittedAs) steps.push(jrStep_(c, 'fix_wait', 'wait', { to: h.fromUserId }));
      return steps;
    }
    if (h.deputyValidatedAt) steps.push(jrStep_(c, 'deputy_ok', 'done', { at: h.deputyValidatedAt, by: h.deputyValidatedBy }));
  }
  var received = h.receivedAmount != null ? h.receivedAmount : h.amount;
  var short = Number(h.shortfall || 0) ? h.shortfall : null;
  if (h.status === 'voided') { steps.push(jrStep_(c, 'voided', 'bad', { at: h.voidedAt, by: h.voidedBy, reason: h.voidReason })); return steps; }
  if (h.status === 'pending') { steps.push(jrStep_(c, 'recv_wait', 'wait', { to: h.toUserId })); return steps; }
  if (h.status === 'disputed') {
    steps.push(jrStep_(c, 'disputed', 'bad', { at: h.disputedAt, by: h.disputedBy || h.toUserId, reason: h.disputeNote }));
    steps.push(jrStep_(c, 'settle_wait', 'wait', {}));
    return steps;
  }
  if (h.disputedAt) steps.push(jrStep_(c, 'disputed', 'bad', { at: h.disputedAt, by: h.disputedBy || h.toUserId, reason: h.disputeNote }));
  if (h.resolvedAt) {
    if (h.status === 'rejected') steps.push(jrStep_(c, 'settled_rejected', 'bad', { at: h.resolvedAt, by: h.resolvedBy, reason: h.resolutionNote }));
    else steps.push(jrStep_(c, 'settled_ok', 'done', { at: h.resolvedAt, by: h.resolvedBy, amount: vis ? received : null, short: vis ? short : null, reason: h.resolutionNote }));
  } else if (h.confirmedAt) {
    steps.push(jrStep_(c, 'received', 'done', { at: h.confirmedAt, by: h.confirmedBy || h.toUserId, amount: vis ? received : null, short: vis ? short : null }));
  }
  return steps;
}
// an area batch up to the deputy's decision
function jrBatchSteps_(c, b) {
  var vis = jrVisibleBatch_(c, b), steps = [];
  (b.history || []).forEach(function (v) {
    steps.push(jrStep_(c, 'batch_up', 'done', { at: v.submittedAt, by: b.uploadedBy, rev: v.revision, amount: vis ? v.netCashOwed : null }));
    steps.push(jrStep_(c, 'batch_rej', 'bad', { at: v.rejectedAt, by: v.rejectedBy, reason: v.rejectionNote }));
  });
  var rev = Number(b.revision || 1);
  var amount = vis && b.breakdown ? b.breakdown.netCashOwed : null;
  if (rev > 1) steps.push(jrStep_(c, 'batch_resent', 'done', { at: b.resubmittedAt || b.createdAt, by: b.uploadedBy, rev: rev, amount: amount }));
  else steps.push(jrStep_(c, 'batch_up', 'done', { at: b.createdAt, by: b.uploadedBy, amount: amount }));
  if (b.status === 'deputy_approved') steps.push(jrStep_(c, 'batch_ok', 'done', { at: b.deputyActedAt, by: b.deputyActedBy }));
  else if (b.status === 'deputy_rejected') {
    steps.push(jrStep_(c, 'batch_rej', 'bad', { at: b.deputyActedAt, by: b.deputyActedBy, reason: b.rejectionNote }));
    steps.push(jrStep_(c, 'batch_fix', 'wait', { to: b.uploadedBy }));
  } else steps.push(jrStep_(c, 'batch_wait', 'wait', {}));
  return steps;
}
function jrVersionSteps_(c, h) {
  var out = [];
  jrVersions_(c, h).forEach(function (v, i) { out = out.concat(jrHandoffSteps_(c, v, { resent: i > 0 })); });
  return out;
}
// a handover and everything after it: its versions, then the handover that took
// its cash, up to the bank
function jrPath_(c, h, o) {
  o = o || {};
  h = jrLatest_(c, h);
  var key = h.id + '|' + (o.skipBatch ? 1 : 0) + '|' + (o.depth || 0);
  if (c.memo[key]) return c.memo[key];
  var out = [];
  if (h.viaBulkBatch && !o.skipBatch && c.bById[h.viaBulkBatch]) out = out.concat(jrBatchSteps_(c, c.bById[h.viaBulkBatch]));
  out = out.concat(jrVersionSteps_(c, h));
  if (h.status === 'confirmed' && h.kind !== 'deposit') {
    var parent = h.consumedBy ? c.hById[h.consumedBy] : null;
    if (parent && (o.depth || 0) < JR_MAX_DEPTH_) out = out.concat(jrPath_(c, parent, { depth: (o.depth || 0) + 1 }));
    else {
      // not taken up (any more): earlier requests that were returned or rejected
      // released it, and they stay in its journey
      var seen = Object.create(null);
      (c.bySource[h.id] || []).map(function (p) { return jrLatest_(c, p); }).filter(function (p) {
        if (seen[p.id] || (p.status !== 'rejected' && p.status !== 'returned')) return false;
        return (seen[p.id] = true);
      }).sort(function (a, b) { return new Date(a.createdAt) - new Date(b.createdAt); }).forEach(function (p) {
        out = out.concat(jrVersionSteps_(c, p));
      });
      if (!out.length || out[out.length - 1].st !== 'wait') out.push(jrStep_(c, 'pass_wait', 'wait', { to: h.toUserId, kind: h.kind }));
    }
  }
  c.memo[key] = out;
  return out;
}
// what a handover is made of, one condensed step per source, lowest first
function jrDown_(c, h, out, depth) {
  if (depth > JR_MAX_DEPTH_ || out.length >= 40) return;
  var srcs = (h.sourceHandoffIds || []).map(function (id) { return c.hById[id]; }).filter(Boolean);
  srcs.slice(0, JR_MAX_SOURCES_).forEach(function (s) {
    jrDown_(c, s, out, depth + 1);
    out.push(jrStep_(c, 'src_handoff', 'done', { kind: s.kind, at: s.confirmedAt || s.createdAt, by: s.fromUserId, to: s.toUserId,
      amount: jrVisibleHandoff_(c, s) ? s.amount : null, loc: s.locationId }));
  });
  if (srcs.length > JR_MAX_SOURCES_) out.push(jrStep_(c, 'src_more', 'done', { n: srcs.length - JR_MAX_SOURCES_ }));
  var es = (h.sourceEntryIds || []).map(function (id) { return c.eById[id]; }).filter(Boolean);
  if (es.length) {
    var seen = es.map(function (e) { return e.createdAt; }).filter(Boolean).sort()[0];
    var allVisible = es.every(function (e) { return jrVisibleEntry_(c, e); });
    out.push(jrStep_(c, 'src_entries', 'done', { n: es.length, at: seen, day: es.map(function (e) { return e.date; }).sort()[0], by: es[0].enteredBy,
      amount: allVisible ? computeNet_(es).netCashOwed : null, loc: es[0].locationId }));
  }
}
function jrOpenKey_(c, e) {
  if (!c.posMap) c.posMap = posById_();
  var store = c.storeByLoc[e.locationId], loc = c.locById[e.locationId], area = loc ? c.clusterById[loc.clusterId] : null;
  var carId = entryCarId_(e, c.posMap);
  // a car's day the area manager typed is his cash, not the driver's
  if (area && areaManagersEntry_(e, area)) return { k: 'open_area', to: area.clusterManagerUserId };
  if (carId && !(store && e.enteredBy === store.storeManagerUserId)) return { k: 'open_car', to: c.carById[carId] ? trailAt_(c.carById[carId], e.date).driverUserId : e.enteredBy };
  return { k: 'open_branch', to: store ? store.storeManagerUserId : null };
}
function jrEntrySteps_(c, e) {
  var steps = [];
  var group = e.submissionId && c.siblings[e.submissionId] ? c.siblings[e.submissionId].filter(function (x) { return !x.voided && jrVisibleEntry_(c, x); }) : (e.voided ? [] : [e]);
  var net = group.length ? computeNet_(group).netCashOwed : 0;
  var batch = e.batchId ? c.bById[e.batchId] : null;
  var cancelled = e.voided && e.voidReason && !e.voidedWithBatch;
  // a line of a rejected version is not in any handover: it follows its batch
  if (batch && !cancelled && e.voided) return jrBatchJourney_(c, batch);
  if (batch && !cancelled) steps = steps.concat(jrBatchSteps_(c, batch));
  else steps.push(jrStep_(c, 'entered', 'done', { at: e.createdAt, day: e.date, by: e.enteredBy, amount: group.length ? net : null, loc: e.locationId }));
  if (cancelled) { steps.push(jrStep_(c, 'voided', 'bad', { at: e.voidedAt, by: e.voidedBy, reason: e.voidReason })); return steps; }
  var dep = null, firsts = [];
  (c.byEntry[e.id] || []).forEach(function (h) { if (h.kind === 'deposit') { if (h.direct && h.status !== 'voided') dep = h; } else firsts.push(h); });
  if (dep) {
    steps.push(jrStep_(c, 'direct_deposit', 'done', { at: dep.confirmedAt || dep.createdAt, by: dep.fromUserId, amount: e.directDepositAmount, ref: e.directDepositRef, loc: dep.locationId }));
    if (dep.reconciled) jrMatchSteps_(c, dep).forEach(function (s) { steps.push(s); });
  }
  var main = e.consumedBy ? c.hById[e.consumedBy] : null;
  var mainIds = Object.create(null);
  if (main) jrVersions_(c, jrLatest_(c, main)).forEach(function (v) { mainIds[v.id] = true; });
  firsts.sort(function (a, b) { return new Date(a.createdAt) - new Date(b.createdAt); });
  firsts.forEach(function (h) {
    if (mainIds[h.id]) return;
    // an earlier attempt: rejected after a dispute, or returned and waiting for its correction
    jrHandoffSteps_(c, h, {}).forEach(function (s) { steps.push(s); });
  });
  if (main) {
    steps = steps.concat(jrPath_(c, main, { skipBatch: true }));
  } else if (batch && batch.status === 'deputy_approved' && e.consumedBy === batch.id) {
    steps.push(jrStep_(c, 'batch_nocash', 'done', {}));
  } else if (!e.voided && net > 0.005 && !(batch && batch.status !== 'deputy_approved') && !steps.some(function (s) { return s.st === 'wait'; })) {
    var open = jrOpenKey_(c, e);
    steps.push(jrStep_(c, open.k, 'wait', { to: open.to }));
  }
  // a banked-at-source day waits for the bank statement only when nothing else is pending
  if (dep && !dep.reconciled && !steps.some(function (s) { return s.st === 'wait'; })) steps.push(jrStep_(c, 'match_wait', 'wait', {}));
  return steps;
}
function jrStage_(c, e) {
  var steps = jrEntrySteps_(c, e), last = steps[steps.length - 1];
  if (!last) return null;
  var s = { k: last.k, st: last.st };
  if (last.at) s.at = last.at;
  if (last.byName) s.byName = last.byName;
  if (last.toName) s.toName = last.toName;
  if (last.rev) s.rev = last.rev;
  if (last.kind) s.kind = last.kind;
  return s;
}

// the batch's own steps, and for an approved one the handovers it produced
function jrBatchJourney_(c, b) {
  var steps = jrBatchSteps_(c, b);
  if (b.status === 'deputy_approved') {
    var results = (b.resultHandoffIds || []).map(function (id) { return c.hById[id]; }).filter(Boolean)
      .sort(function (x, y) { return new Date(x.createdAt) - new Date(y.createdAt); });
    if (!results.length) steps.push(jrStep_(c, 'batch_nocash', 'done', {}));
    results.forEach(function (r) {
      jrPath_(c, r, { skipBatch: true }).forEach(function (s) { var cp = Object.assign({}, s); if (!cp.loc) cp.loc = r.locationId; steps.push(cp); });
    });
  }
  return steps;
}

function actionGetJourney_(req, user) {
  var c = jrCtx_(user), steps = [], subject;
  if (req.entryId) {
    var e = c.eById[req.entryId];
    if (!e) return { ok: false, error: 'not_found' };
    if (!jrVisibleEntry_(c, e)) return { ok: false, error: 'forbidden' };
    subject = { type: 'entry', id: e.id };
    steps = jrEntrySteps_(c, e);
  } else if (req.handoffId) {
    var h = c.hById[req.handoffId];
    if (!h) return { ok: false, error: 'not_found' };
    if (!jrVisibleHandoff_(c, h)) return { ok: false, error: 'forbidden' };
    subject = { type: 'handoff', id: h.id };
    var down = [];
    h = jrLatest_(c, h);
    jrDown_(c, h, down, 0);
    steps = down.concat(jrPath_(c, h, {}));
  } else if (req.batchId) {
    var b = c.bById[req.batchId];
    if (!b) return { ok: false, error: 'not_found' };
    if (!jrVisibleBatch_(c, b)) return { ok: false, error: 'forbidden' };
    subject = { type: 'batch', id: b.id };
    steps = jrBatchJourney_(c, b);
  } else return { ok: false, error: 'invalid_input' };
  return { ok: true, subject: subject, steps: steps };
}

// The dashboard screen used to fire three separate web-app requests
// (getSalesReport + listHandoffs + listDashboard) in parallel from the
// client. Each Apps Script web-app invocation carries its own fixed
// execution overhead on top of whatever it actually does, so three
// requests cost roughly three times that overhead even though readSheet's
// own cache makes the underlying Sheet reads cheap. Bundling all three
// into one action and one round trip is what actually cuts perceived
// dashboard load time -- readSheet's cache means calling all three
// original functions here costs no extra Sheet reads over calling them
// separately.
function actionDashboardAll_(req, user) {
  // one read of handovers and entries for every date walk below; nothing here writes
  var ex = exec_(); ex.hoCtx = null; ex.hoCtx = hoDateCtx_();
  try { return dashboardAllInner_(req, user); } finally { ex.hoCtx = null; }
}
function dashboardAllInner_(req, user) {
  msMark_('d0'); var report = actionSalesReport_(req, user); msMark_('dRep');
  if (!report.ok) return report;
  var handoffs = actionListHandoffs_(req, user); msMark_('dHo');
  if (!handoffs.ok) return handoffs;
  var dashboard = actionDashboard_(req, user); msMark_('dDash');
  if (!dashboard.ok) return dashboard;
  // every handover id the viewer's role sees, filtered or not: an entry whose handover lies
  // outside the filter is not "waiting for the deputy"
  var scopedIds = readSheetRO_(SHEETS.HANDOFFS).filter(function (h) { return isCompanyWide_(user.role) || ((h.fromUserId === user.id || h.toUserId === user.id) && inActiveArea_(user, h)); }).map(function (h) { return h.id; });
  // half of an entry's fields are empty: left out, the answer shrinks by about half
  // (zeros and false too since 2026-11-30, the same rule as every big list: leanRows_)
  if (report.entries) report.entries = leanRows_(report.entries.map(function (e) {
    var o = {};
    for (var k in e) if (e.hasOwnProperty(k)) o[k] = e[k];
    return o;
  }));
  return { ok: true, report: report, handoffs: handoffs, dashboard: dashboard, handoffIds: scopedIds };
}

// ---------- Sales report ----------

function actionSalesReport_(req, user) {
  // A branch manager reads their own branch's report; an area manager
  // their own area's; everyone company-wide sees all of it. The scoping
  // below is what keeps the filters honest — a filter the client sends for
  // someone else's branch simply narrows an already-scoped set.
  // another role reads it once the admin gives it a screen built on it, scoped to its branches (permBranchIds_)
  var rptGranted = !isCompanyWide_(user.role) && user.role !== 'cluster_manager' && user.role !== 'store_manager';
  if (rptGranted && !permAnyScreen_(user, ['scr_dashboard', 'scr_report', 'scr_comparison'])) {
    return { ok: false, error: 'forbidden' };
  }

  // A voided entry (a rejected area-manager bulk batch, see
  // actionDeputyRejectBatch_) was never real committed sales activity —
  // exclude it from reporting the same way it's excluded from ever
  // re-entering a handoff.
  // the request's shared parse; nothing below changes a row, and the rows returned are copies (2026-12-02, speed)
  var entries = readSheetRO_(SHEETS.ENTRIES).filter(function (e) { return !e.voided; });
  var locations = readSheet(SHEETS.LOCATIONS);
  var locById = {};
  locations.forEach(function (l) { locById[l.id] = l; });

  if (user.role === 'cluster_manager') {
    var myLocationIds = locations
      .filter(function (l) { return clusterManagerOwnsCluster_(user.id, l.clusterId); })
      .map(function (l) { return l.id; });
    entries = entries.filter(function (e) { return myLocationIds.indexOf(e.locationId) >= 0; });
  }

  if (user.role === 'store_manager') {
    var myStore = storeOfManager_(user.id);
    entries = myStore ? entries.filter(function (e) { return e.locationId === myStore.locationId; }) : [];
  }
  if (rptGranted) {
    var grantLocs = permBranchIds_(user) || [];
    entries = entries.filter(function (e) { return grantLocs.indexOf(e.locationId) >= 0; });
  }

  if (req.clusterId) {
    entries = entries.filter(function (e) { var l = locById[e.locationId]; return l && l.clusterId === req.clusterId; });
  }
  // Payment method filters on how the money arrived, not on the source.
  // Payment method is how a sale was paid (cash or card); movement type is
  // everything else that moves the cash figure. The old combined values
  // still work on paymentMethod, for a cached client.
  var MOVE_FIELDS_ = { cash: 'cashSales', pos: 'posSales', credit: 'creditSales', delivery: 'deliveryFeeBankAmount',
    other: 'otherCash', expense: 'expenseAmount', deposit: 'directDepositAmount' };
  [req.paymentMethod, req.movementType].forEach(function (key) {
    var field = key && hasOwn_(MOVE_FIELDS_, key) ? MOVE_FIELDS_[key] : null;
    if (field) entries = entries.filter(function (e) { return Number(e[field] || 0) > 0; });
  });
  // The person behind the source (a car's driver, a POS machine's holder),
  // which is a different question from who typed the entry in.
  if (req.driverUserId) {
    // who drove the car or carried the machine on that day, not who does now
    var drvCar = Object.create(null), drvPos = posById_();
    readSheet(SHEETS.CARS).forEach(function (c) { drvCar[c.id] = c; });
    entries = entries.filter(function (e) {
      var x = e.sourceType === 'car' ? drvCar[e.sourceId] : e.sourceType === 'pos' ? drvPos[e.sourceId] : null;
      if (!x) return false;
      x = trailAt_(x, e.date); return (e.sourceType === 'car' ? x.driverUserId : x.assignedUserId) === req.driverUserId;
    });
  }

  if (req.dateFrom) entries = entries.filter(function (e) { return e.date >= req.dateFrom; });
  if (req.dateTo) entries = entries.filter(function (e) { return e.date <= req.dateTo; });
  if (req.locationId) entries = entries.filter(function (e) { return e.locationId === req.locationId; });
  if (req.city) entries = entries.filter(function (e) { var l = locById[e.locationId]; return l && l.city === req.city; });
  if (req.zoneId) entries = entries.filter(function (e) { var l = locById[e.locationId]; return l && l.zoneId === req.zoneId; });
  if (req.sourceType) entries = entries.filter(function (e) { return e.sourceType === req.sourceType; });
  if (req.sourceId) entries = entries.filter(function (e) { return e.sourceId === req.sourceId; });
  if (req.customerId) entries = entries.filter(function (e) { return e.creditCustomerId === req.customerId; });
  if (req.productId) entries = entries.filter(function (e) { return e.productId === req.productId; });
  if (req.enteredBy) entries = entries.filter(function (e) { return e.enteredBy === req.enteredBy; });
  if (req.amountMin != null && req.amountMin !== '') {
    var amtMin = Number(req.amountMin);
    entries = entries.filter(function (e) { return entrySalesTotal_(e) >= amtMin; });
  }
  if (req.amountMax != null && req.amountMax !== '') {
    var amtMax = Number(req.amountMax);
    entries = entries.filter(function (e) { return entrySalesTotal_(e) <= amtMax; });
  }

  var totals = computeNet_(entries);
  var outstanding = computeNet_(entries.filter(function (e) { return !e.consumedBy; }));

  var byLocation = {};
  entries.forEach(function (e) {
    if (!byLocation[e.locationId]) byLocation[e.locationId] = [];
    byLocation[e.locationId].push(e);
  });
  var locationRows = Object.keys(byLocation).map(function (id) {
    var t = computeNet_(byLocation[id]);
    var loc = locById[id] || {};
    return { locationId: id, city: loc.city, name: loc.name, totals: t };
  });

  // Product-level breakdown, across both the cash channel (store/car) and
  // the POS channel — the level the user specifically asked to see, since
  // "net cash owed" alone says nothing about what was actually sold.
  var products = readSheet(SHEETS.PRODUCTS);
  var productById = {};
  products.forEach(function (p) { productById[p.id] = p; });
  var byProductMap = {};
  entries.forEach(function (e) {
    var key = e.productId || '__unspecified__';
    if (!byProductMap[key]) byProductMap[key] = { productId: e.productId || null, cashAmount: 0, posAmount: 0, creditAmount: 0, qty: 0, units: 0, cylindersOut: 0, cylindersIn: 0 };
    var bucket = byProductMap[key];
    // Any entry can carry a cash portion, a card/bank portion, and a credit
    // portion at once now (store/car/pos all support posSales/creditSales),
    // so all three are counted — not either/or like it used to be.
    bucket.posAmount += Number(e.posSales || 0);
    bucket.cashAmount += Number(e.cashSales || 0);
    bucket.creditAmount += Number(e.creditSales || 0);
    bucket.cylindersOut += Number(e.cylindersOut || 0);
    bucket.cylindersIn += Number(e.cylindersIn || 0);
    bucket.qty += 1;
    bucket.units += Number(e.qty || 0) || 0;
  });
  var productRows = Object.keys(byProductMap).map(function (key) {
    var bucket = byProductMap[key];
    var p = bucket.productId ? productById[bucket.productId] : null;
    return {
      productId: bucket.productId, name: p ? p.name : null,
      cashAmount: bucket.cashAmount, posAmount: bucket.posAmount, creditAmount: bucket.creditAmount,
      total: bucket.cashAmount + bucket.posAmount, entryCount: bucket.qty, units: bucket.units,
      cylindersOut: bucket.cylindersOut, cylindersIn: bucket.cylindersIn,
      cylinderBalance: bucket.cylindersOut - bucket.cylindersIn
    };
  }).sort(function (a, b) { return b.total - a.total; });

  // LPG cylinder exchange, by location x product — the operational question
  // is "which branch/car owes how many empties back", not just a company
  // total, so this is deliberately the finer of the two cylinder views.
  var cylByKey = {};
  entries.forEach(function (e) {
    if (!e.productId) return;
    if (!Number(e.cylindersOut) && !Number(e.cylindersIn)) return;
    var key = e.locationId + '|' + e.productId;
    if (!cylByKey[key]) cylByKey[key] = { locationId: e.locationId, productId: e.productId, cylindersOut: 0, cylindersIn: 0 };
    cylByKey[key].cylindersOut += Number(e.cylindersOut || 0);
    cylByKey[key].cylindersIn += Number(e.cylindersIn || 0);
  });
  var cylinderByLocation = Object.keys(cylByKey).map(function (key) {
    var row = cylByKey[key];
    var loc = locById[row.locationId] || {};
    var p = productById[row.productId];
    return {
      locationId: row.locationId, locationName: loc.name, city: loc.city,
      productId: row.productId, productName: p ? p.name : null,
      cylindersOut: row.cylindersOut, cylindersIn: row.cylindersIn,
      cylinderBalance: row.cylindersOut - row.cylindersIn
    };
  }).sort(function (a, b) { return b.cylinderBalance - a.cylinderBalance; });

  // Daily trend (gross sales, all three channels) — feeds the dashboard chart.
  var byDateMap = {};
  entries.forEach(function (e) {
    if (!byDateMap[e.date]) byDateMap[e.date] = 0;
    byDateMap[e.date] += entrySalesTotal_(e);
  });
  var dateRows = Object.keys(byDateMap).sort().map(function (d) { return { date: d, total: byDateMap[d] }; });

  // credit owed per registered customer
  var custById = {};
  readSheet(SHEETS.CUSTOMERS).forEach(function (c) { custById[c.id] = c; });
  var byCustMap = {};
  entries.forEach(function (e) {
    if (!e.creditCustomerId || !(Number(e.creditSales || 0) > 0)) return;
    var row = byCustMap[e.creditCustomerId] || (byCustMap[e.creditCustomerId] = { customerId: e.creditCustomerId, creditSales: 0, count: 0, qty: 0, itemMap: Object.create(null), linesWithoutQty: 0, deliveryFee: 0, commission: 0 });
    row.creditSales += Number(e.creditSales || 0);
    row.count++;
    row.deliveryFee += Number(e.creditDeliveryFee || 0);
    row.commission += Number(e.creditCommission || 0);
    // quantities come from creditItems only; a line with an amount and no
    // items has an unknown quantity, counted apart and never as zero
    var got = false;
    (e.creditItems || []).forEach(function (it) {
      var q = Number(it.qty || 0);
      if (!(q > 0)) return;
      got = true;
      var x = row.itemMap[it.productId] || (row.itemMap[it.productId] = { productId: it.productId, qty: 0, amount: 0 });
      x.qty += q;
      x.amount += it.amount != null ? Number(it.amount) : q * Number(it.unitPrice || 0);
      row.qty += q;
    });
    if (!got) row.linesWithoutQty++;
  });
  var customerRows = Object.keys(byCustMap).map(function (id) {
    var c = custById[id] || {};
    var row = byCustMap[id];
    row.creditSales = Math.round(row.creditSales * 100) / 100;
    row.deliveryFee = Math.round(row.deliveryFee * 100) / 100;
    row.commission = Math.round(row.commission * 100) / 100;
    row.items = Object.keys(row.itemMap).map(function (pid) {
      var x = row.itemMap[pid], p = productById[pid];
      return { productId: pid, name: p ? p.name : null, qty: x.qty, amount: Math.round(x.amount * 100) / 100 };
    }).sort(function (a, b) { return b.qty - a.qty; });
    delete row.itemMap;
    row.code = c.code || null;
    row.name = c.name || null;
    return row;
  }).sort(function (a, b) { return b.creditSales - a.creditSales; });

  return {
    ok: true, totals: totals, outstanding: outstanding,
    byLocation: locationRows, byProduct: productRows, byDate: dateRows, byCustomer: customerRows,
    cylinderByLocation: cylinderByLocation,
    cohort: entryCohort_(entries),
    entries: copyRows_(entries)
  };
}

// ---------- The key figures, from the entries of the period (2026-10-15) ----------
// Every card is a figure of the SAME entries (entry date in the period, place filters):
// sales, card, direct deposits, each deduction and addition, the net (computeNet_ per
// entry), then each entry followed up its chain (consumedBy -> handover -> ... -> deposit)
// to where its cash sits now. A hop received short or over scales what the entry still
// carries (as followRequest_ does) and the gap is its own line, so
//   net = deposited + short + not handed + car>branch + branch>area + deputy + on the way + held
// to the cent. Deposits are never taken by their own date here. Handovers are indexed once.
var COHORT_STAGES_ = ['notHanded', 'carBranch', 'branchArea', 'deputy', 'onway', 'held'];
function cohortStage_(h) {
  if (h.kind === 'deposit') return h.status === 'voided' ? 'held' : 'deposited';
  if (h.kind === 'car_to_location') return h.status === 'rejected' ? 'notHanded' : 'carBranch';
  if (h.kind === 'location_to_cluster') return h.status === 'rejected' ? 'carBranch' : 'branchArea';
  if (h.kind === 'cluster_to_collector') {
    if (h.status === 'pending_deputy') return 'deputy';
    if (h.status === 'confirmed') return 'held';
    if (h.status === 'returned' || h.status === 'rejected' || h.status === 'voided') return 'branchArea';
    return 'onway';
  }
  if (h.kind === 'collector_to_collector') return h.status === 'confirmed' || h.status === 'rejected' ? 'held' : 'onway';
  return 'notHanded';
}
// what a confirmed hop was declared at: its originalAmount, or for a receipt corrected
// before originalAmount was kept, the first correction's starting figure
function cohortDeclared_(h) {
  if (h.originalAmount != null) return Number(h.originalAmount);
  if (h.receiptCorrections && h.receiptCorrections.length) return Number(h.receiptCorrections[0].fromAmount);
  return null;
}
// one entry's place in the chain: { s: stage, f: the share it still carries after short hops }
function cohortWalk_(e, byId, bById) {
  var stage = 'notHanded', f = 1, cur = e.consumedBy ? byId[e.consumedBy] : null, hops = 0;
  if (e.consumedBy && !cur) {
    var bt = bById[e.consumedBy];
    // an approved batch whose branch netted to nothing has no handover: settled at the branch
    stage = !bt ? 'notHanded' : bt.status === 'pending_deputy' ? 'deputy' : bt.status === 'deputy_approved' ? 'settled' : 'branchArea';
  }
  while (cur && hops++ < 25) {
    stage = cohortStage_(cur);
    if (cur.kind !== 'deposit' && cur.status === 'confirmed') {
      var decl = cohortDeclared_(cur), got = Number(cur.amount || 0);
      if (decl != null && decl > 0 && Math.abs(decl - got) > 0.004) f = f * got / decl;
    }
    if (stage === 'deposited' || cur.status !== 'confirmed' || !cur.consumedBy) break;
    var nx = byId[cur.consumedBy];
    if (!nx || (nx.kind === 'deposit' && nx.status === 'voided')) break;
    cur = nx;
  }
  return { s: stage, f: f };
}
// Shares a total of whole cents over raw (unrounded) amounts by the largest remainder, ties by id,
// so the parts add up to round(total) exactly. The client's cohortSum_ does the same.
function cohortCents_(raws, ids) {
  var total = Math.round(raws.reduce(function (s, v) { return s + v; }, 0) * 100);
  var fl = raws.map(function (v) { return Math.floor(v * 100 + 1e-7); });
  var left = total - fl.reduce(function (s, v) { return s + v; }, 0);
  var order = raws.map(function (v, i) { return i; }).sort(function (a, b) {
    var ra = raws[a] * 100 - fl[a], rb = raws[b] * 100 - fl[b];
    return rb - ra > 1e-9 ? 1 : ra - rb > 1e-9 ? -1 : (String(ids[a]) < String(ids[b]) ? -1 : 1);
  });
  for (var k = 0; left > 0 && k < order.length; k++, left--) fl[order[k]]++;
  for (k = order.length - 1; left < 0 && k >= 0; k--, left++) fl[order[k]]--;
  return fl;
}
function entryCohort_(entries, c) {
  c = c || {};
  var byId = c.hById, bById = c.bById, hist = vatHistory_();
  if (!byId) { byId = Object.create(null); readSheetRO_(SHEETS.HANDOFFS).forEach(function (h) { byId[h.id] = h; }); }
  if (!bById) { bById = Object.create(null); readSheetRO_(SHEETS.AREA_BULK_BATCHES).forEach(function (b) { bById[b.id] = b; }); }
  function cents(v) { return Math.round(Number(v || 0) * 100); }
  var live = (entries || []).filter(function (e) { return e && !e.voided; });
  var nets = live.map(function (e) { return computeNet_([e], hist); });
  var raws = nets.map(function (b) { return b.netCashOwed; }), ids = live.map(function (e) { return e.id; });
  var nC = cohortCents_(raws, ids);
  var K = { sales: 0, pos: 0, direct: 0, net: 0, deposited: 0, short: 0, settled: 0 }, stg = {}, byEntry = {};
  COHORT_STAGES_.forEach(function (k) { stg[k] = 0; });
  var ded = { delivery: 0, expenses: 0, credit: 0, creditDelivery: 0, channelCom: 0, discounts: 0, transfers: 0 };
  var add = { otherCash: 0, creditDeliveryFees: 0, channelDeliveryFees: 0 };
  live.forEach(function (e, i) {
    var b = nets[i], n = nC[i];
    var sales = cents(b.storeCash + b.carCash + b.posCash + b.posSales), pos = cents(b.posSales), direct = cents(b.directDeposit);
    var lines = { expenses: cents(b.expenses), credit: cents(b.creditSales), creditDelivery: cents(b.creditDeliveryUnpaid + b.creditCommissions),
      channelCom: cents(b.channelCommissions), discounts: cents(b.discounts), transfers: cents(b.bankTransfers) };
    var adds = { otherCash: cents(b.otherCash), creditDeliveryFees: cents(b.creditDeliveryFees), channelDeliveryFees: cents(b.channelDeliveryFees) };
    K.sales += sales; K.pos += pos; K.direct += direct;
    Object.keys(lines).forEach(function (k) { ded[k] += lines[k]; });
    Object.keys(adds).forEach(function (k) { add[k] += adds[k]; });
    // the delivery line (net of VAT) is what is left, so the lines add up to this entry's cents exactly
    var other = Object.keys(lines).reduce(function (s, k) { return s + lines[k]; }, 0), plus = Object.keys(adds).reduce(function (s, k) { return s + adds[k]; }, 0);
    ded.delivery += sales - pos - direct - other + plus - n;
    K.net += n;
    var w = cohortWalk_(e, byId, bById);
    var carried = Math.round(n * w.f), sh = n - carried;
    K.short += sh;
    if (w.s === 'deposited') K.deposited += carried; else if (w.s === 'settled') K.settled += carried; else stg[w.s] += carried;
    byEntry[e.id] = { s: w.s, r: raws[i], f: w.f };
  });
  function sar(x) { return x / 100; }
  var out = { sales: sar(K.sales), pos: sar(K.pos), direct: sar(K.direct), net: sar(K.net), deposited: sar(K.deposited), settled: sar(K.settled), short: sar(K.short),
    remaining: sar(K.net - K.deposited - K.settled), deductions: {}, additions: {}, stages: {} };
  Object.keys(ded).forEach(function (k) { out.deductions[k] = sar(ded[k]); });
  Object.keys(add).forEach(function (k) { out.additions[k] = sar(add[k]); });
  COHORT_STAGES_.forEach(function (k) { out.stages[k] = sar(stg[k]); });
  return { totals: out, byEntry: byEntry };
}

// ---------- Shortfall accountability ----------
// A handoff's shortfall (declared vs. actually received) is recorded at
// the handoff level — but the handoff can bundle several daily_entries,
// each possibly entered by a different person (a store manager's own cash
// plus one or more drivers' car cash, all swept into one location→cluster
// handoff). There is no way to know with certainty *whose* cash was
// actually short, so this attributes each entry's share of the shortfall
// proportionally to its share of the handoff's total declared cash —
// an honest estimate, not a claim of proven fault. Proportional attribution
// is scoped to location_to_cluster handoffs only, since those are the ones
// that can bundle several entrants' entries into one batch; a shortfall
// discovered later, at the cluster_to_collector step, is the area manager's
// own accountability (cash they had already accepted), not something to pin
// back on a driver. A car_to_location handoff never needs the proportional
// split at all — it only ever carries one driver's own entries, so its
// shortfall is attributed to that driver directly (h.fromUserId).
function actionShortfallByEntrant_(req, user) {
  requireCompanyWide_(user);
  // the report's own period and place (a hop belongs to the filter by the day of its entries and its branch)
  var allH = readSheet(SHEETS.HANDOFFS), inFilter = dashFilterOn_(req) ? Object.create(null) : null;
  if (inFilter) filterHandoffs_(allH, req, allH).forEach(function (h) { inFilter[h.id] = 1; });
  var pool = inFilter ? allH.filter(function (h) { return inFilter[h.id]; }) : allH;
  var flagged = pool.filter(function (h) {
    return h.kind === 'location_to_cluster' && h.shortfall != null && Math.abs(Number(h.shortfall)) > 0.01;
  });
  var flaggedCar = pool.filter(function (h) {
    return h.kind === 'car_to_location' && h.shortfall != null && Math.abs(Number(h.shortfall)) > 0.01;
  });

  var byEntrant = {}; // userId -> { userId, totalShortfall, handoffIds:{} }
  var rows = flagged.map(function (h) {
    var entries = (h.sourceEntryIds || []).map(function (id) { return getById_(SHEETS.ENTRIES, id); }).filter(Boolean);
    (h.sourceHandoffIds || []).forEach(function (id) {
      var car = getById_(SHEETS.HANDOFFS, id);
      if (car) (car.sourceEntryIds || []).forEach(function (x) { var e = getById_(SHEETS.ENTRIES, x); if (e) entries.push(e); });
    });
    var totalDeclaredCash = entries.reduce(function (s, e) { return s + Number(e.cashSales || 0); }, 0);
    var entrants = entries.map(function (e) {
      var share = totalDeclaredCash > 0 ? Number(e.cashSales || 0) / totalDeclaredCash : 0;
      var attributed = Math.round(Number(h.shortfall) * share * 100) / 100;
      if (!byEntrant[e.enteredBy]) byEntrant[e.enteredBy] = { userId: e.enteredBy, totalShortfall: 0, handoffIds: {} };
      byEntrant[e.enteredBy].totalShortfall += attributed;
      byEntrant[e.enteredBy].handoffIds[h.id] = true;
      return { userId: e.enteredBy, sourceType: e.sourceType, sourceId: e.sourceId, cashSales: Number(e.cashSales || 0), attributedShortfall: attributed };
    });
    return {
      handoffId: h.id, locationId: h.locationId, originalAmount: h.originalAmount,
      receivedAmount: h.amount, shortfall: h.shortfall, confirmedAt: h.confirmedAt, entrants: entrants
    };
  }).concat(flaggedCar.map(function (h) {
    var attributed = Math.round(Number(h.shortfall) * 100) / 100;
    if (!byEntrant[h.fromUserId]) byEntrant[h.fromUserId] = { userId: h.fromUserId, totalShortfall: 0, handoffIds: {} };
    byEntrant[h.fromUserId].totalShortfall += attributed;
    byEntrant[h.fromUserId].handoffIds[h.id] = true;
    return {
      handoffId: h.id, locationId: h.locationId, originalAmount: h.originalAmount,
      receivedAmount: h.amount, shortfall: h.shortfall, confirmedAt: h.confirmedAt,
      entrants: [{ userId: h.fromUserId, sourceType: 'car', sourceId: h.carId, cashSales: Number(h.originalAmount || h.amount || 0), attributedShortfall: attributed }]
    };
  }));

  var byEntrantList = Object.keys(byEntrant).map(function (uid) {
    var b = byEntrant[uid];
    return { userId: b.userId, totalShortfall: Math.round(b.totalShortfall * 100) / 100, handoffCount: Object.keys(b.handoffIds).length };
  }).sort(function (a, b) { return b.totalShortfall - a.totalShortfall; });

  return { ok: true, byEntrant: byEntrantList, handoffs: rows };
}

// ---------- Dashboard period comparison ----------
// Last 7 days vs. the 7 days before that — a fixed, no-input comparison so
// the dashboard always has something to show without the viewer having to
// configure a date range first. `date` on daily_entries is a plain
// YYYY-MM-DD string (same as everywhere else this app filters by date), so
// comparing as strings avoids any timezone ambiguity from parsing into Date.
function addDaysIso_(iso, n) {
  var d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
// (2026-10-14) The chosen period against the period of the same length right
// before it, with the same city/area/branch.
function actionDashboardComparison_(req, user) {
  requireCompanyWide_(user);
  // no period asked (an older screen): the last 7 days against the 7 before, as it always was.
  // The dashboard itself does not call this for "all" and shows no comparison.
  req = Object.assign({}, req);
  if (!req.dateFrom || !req.dateTo || req.dateFrom > req.dateTo) { req.dateTo = todayRiyadh_(); req.dateFrom = addDaysIso_(req.dateTo, -6); }
  var entries = readSheet(SHEETS.ENTRIES).filter(function (e) { return !e.voided; });
  var locById = {}; readSheet(SHEETS.LOCATIONS).forEach(function (l) { locById[l.id] = l; });
  entries = entries.filter(function (e) {
    var l = locById[e.locationId];
    if (req.locationId && e.locationId !== req.locationId) return false;
    if (req.clusterId && !(l && l.clusterId === req.clusterId)) return false;
    if (req.city && !(l && l.city === req.city)) return false;
    return true;
  });
  var span = Math.round((new Date(req.dateTo + 'T12:00:00Z') - new Date(req.dateFrom + 'T12:00:00Z')) / 86400000) + 1;
  var previousEnd = addDaysIso_(req.dateFrom, -1), previousStart = addDaysIso_(previousEnd, -(span - 1));

  function rangeTotals_(fromStr, toStr) {
    var inRange = entries.filter(function (e) { return e.date >= fromStr && e.date <= toStr; });
    var net = computeNet_(inRange);
    var gross = inRange.reduce(function (s, e) { return s + entrySalesTotal_(e); }, 0);
    return { gross: gross, netCashOwed: net.netCashOwed, entryCount: inRange.length };
  }

  return {
    ok: true,
    current: rangeTotals_(req.dateFrom, req.dateTo),
    previous: rangeTotals_(previousStart, previousEnd),
    period: { current: { from: req.dateFrom, to: req.dateTo }, previous: { from: previousStart, to: previousEnd }, days: span }
  };
}

// ---------- Held-cash-by-person trend ----------
// A day-by-day reconstruction of who was holding confirmed-but-not-yet-
// handed-on cash, for the last 14 days. Uses the exact same "held" rule as
// actionDashboard_'s companyHeldByHolder snapshot (status === 'confirmed'
// or resolved-as-confirm, and not yet consumedBy a further handoff) so the
// trend's last day always matches that live snapshot — it just replays the
// same rule at each day's end instead of only "now". No new sheet or
// history table: everything needed (confirmedAt/resolvedAt, consumedBy,
// and the createdAt of whatever consumed it) already lives on the handoff
// rows themselves.
function actionHeldCashTrend_(req, user) {
  requireCompanyWide_(user);
  // (2026-10-14) the chosen period and place; no period: the last 14 days. Over 62 days: one point a week.
  var allH = readSheet(SHEETS.HANDOFFS);
  var handoffs = filterHandoffs_(allH, req, allH, true);
  var todayStr = todayRiyadh_();
  var endDay = req.dateTo && req.dateTo < todayStr ? req.dateTo : todayStr;
  var startDay = req.dateFrom || addDaysIso_(endDay, -13);
  if (startDay > endDay) startDay = endDay;
  var spanDays = Math.round((new Date(endDay + 'T12:00:00Z') - new Date(startDay + 'T12:00:00Z')) / 86400000) + 1;
  var weekly = spanDays > 62;


  var createdAtById = {};
  allH.forEach(function (h) { createdAtById[h.id] = h.kind === 'deposit' ? depBankedAt_(h) : h.createdAt; });

  var windows = handoffs.map(function (h) {
    if (h.status !== 'confirmed') return null;
    var heldFromAt = h.resolvedAt || h.confirmedAt;
    if (!heldFromAt || !h.toUserId) return null;
    var untilAt = h.consumedBy ? createdAtById[h.consumedBy] : null;
    return {
      holderId: h.toUserId,
      amount: Number(h.amount || 0),
      // Riyadh days, as the dates below are (2026-12-11 review: the UTC day put a receipt or deposit made between
      // midnight and 03:00 Riyadh on the day before)
      fromDay: riyadhDay_(heldFromAt),
      untilDay: untilAt ? riyadhDay_(untilAt) : null
    };
  }).filter(function (w) { return w; });

  var holderIds = {};
  windows.forEach(function (w) { holderIds[w.holderId] = true; });

  var dates = [];
  if (weekly) { for (var wd = endDay; wd >= startDay; wd = addDaysIso_(wd, -7)) dates.unshift(wd); }
  else { for (var di = 0; di < spanDays; di++) dates.push(addDaysIso_(startDay, di)); }

  var series = dates.map(function (dayStr) {
    var byHolder = {};
    windows.forEach(function (w) {
      if (w.fromDay <= dayStr && (!w.untilDay || w.untilDay > dayStr)) {
        byHolder[w.holderId] = (byHolder[w.holderId] || 0) + w.amount;
      }
    });
    return { date: dayStr, byHolder: byHolder };
  });

  return { ok: true, dates: dates, holderIds: Object.keys(holderIds), series: series, weekly: weekly };
}

// The audit log, filtered BEFORE the limit (2026-10-14): a date range or a word
// older than the latest rows is found, not silently missed. Filters: dateFrom /
// dateTo (UTC day of the row, YYYY-MM-DD), text (action, person's name, detail,
// time; case-blind), userId, auditAction (the route key "action" is taken).
// order 'old' lists the oldest first. Returns audit (at most limit rows),
// matched (rows passing the filters) and total (the whole log).
// ---------- Who did what on a business day (2027-01-02, the owner: "the timeline actions by users in details") ----------
// Read only. The days' saves, corrections and cancellations, each request on its way to the bank, the purchases and
// the cars moved, in the order they happened, and on one day what is still missing. A person sees the branches
// their own entries list shows; a handover's figures follow the journey's rule.
function actionDayTimeline_(req, user) {
  var from = String(req.dateFrom || ''), to = String(req.dateTo || from);
  if (!invDateOk_(from) || !invDateOk_(to) || from > to) return { ok: false, error: 'invalid_date' };
  if (costDateAdd_(from, 31) < to) return { ok: false, error: 'period_too_long' };
  var c = jrCtx_(user), see = entriesScope_(user), out = [], subs = Object.create(null), ids = Object.create(null), hs = Object.create(null), q = [];
  function place(id) { var l = c.locById[id]; return !!l && (!req.locationId || id === req.locationId) && (!req.clusterId || l.clusterId === req.clusterId) && (!req.city || l.city === req.city); }
  function mine(id) { return place(id) && see({ locationId: id, id: '' }); }
  function add(k, st, o) { var s = jrStep_(c, k, st, o); if (!s.at) return; if (s.by) s.role = (c.uById[s.by] || {}).role || ''; out.push(s); }
  c.entries.forEach(function (e) {
    if (e.date < from || e.date > to || !place(e.locationId) || !see(e)) return;
    ids[e.id] = 1;
    var key = e.submissionId || e.txNo || e.id, s = subs[key] = subs[key] || { loc: e.locationId, by: e.enteredBy, at: e.createdAt, ref: e.txNo, amount: 0, card: 0, units: Object.create(null), day: e.date, dead: 0, all: 0, fix: e.correctedFrom ? e.correctionReason || '-' : '' };
    s.amount += Number(e.cashSales || 0) + Number(e.posSales || 0); s.card += Number(e.directDepositAmount || 0); s.all++; s.units[dayUnitOf_(e.sourceType, e.sourceId, c.posMap || (c.posMap = posById_()), e.date)] = 1;
    if (e.voided) { s.dead++; s.va = e.voidedAt; s.vb = e.voidedBy; s.vr = e.voidReason; }
    (c.byEntry[e.id] || []).forEach(function (h) { if (!hs[h.id]) { hs[h.id] = h; q.push(h); } });
    if (e.consumedBy && c.hById[e.consumedBy] && !hs[e.consumedBy]) { hs[e.consumedBy] = c.hById[e.consumedBy]; q.push(c.hById[e.consumedBy]); }
  });
  Object.keys(subs).forEach(function (k) {
    var s = subs[k], n = Object.keys(s.units).length, r2 = function (x) { return Math.round(x * 100) / 100; };
    add(s.fix ? 'tl_resaved' : 'tl_saved', 'done', { at: s.at, by: s.by, loc: s.loc, ref: s.ref, amount: r2(s.amount), card: s.card ? r2(s.card) : null, n: n, day: s.day, reason: s.fix && s.fix !== '-' ? s.fix : null });
    if (s.dead) add('tl_cancelled', 'bad', { at: s.va, by: s.vb, loc: s.loc, ref: s.ref, reason: s.vr, n: s.dead < s.all ? s.dead : null, day: s.day });
  });
  // the requests these lines are in, then up to the bank
  while (q.length) {
    var h = q.shift(); (c.bySource[h.id] || []).concat(h.consumedBy && c.hById[h.consumedBy] ? [c.hById[h.consumedBy]] : []).forEach(function (u) { if (!hs[u.id]) { hs[u.id] = u; q.push(u); } });
  }
  Object.keys(hs).forEach(function (id) {
    var h = hs[id]; if (h.direct) return; // said on the save itself
    jrHandoffSteps_(c, h, { resent: !!h.resubmitOf }).forEach(function (s) {
      if (s.st === 'wait' || !s.at) return;
      s.tx = h.txNo || ''; s.loc = s.loc || h.locationId || ''; s.day = h.handoffDate || ''; if (h.kind === 'deposit') s.amount = null; // one deposit carries many branches
      if (s.by) s.role = (c.uById[s.by] || {}).role || ''; out.push(s);
    });
  });
  if (['collector', 'driver', 'branch_worker'].indexOf(user.role) < 0) {
    var buys = Object.create(null);
    readSheet(SHEETS.INV_MOVES).forEach(function (m) {
      if (m.kind !== 'purchase' || m.voided || m.date < from || m.date > to || !mine(m.locationId)) return;
      var k = m.locationId + '|' + m.enteredBy + '|' + String(m.createdAt).slice(0, 16), b = buys[k] = buys[k] || { at: m.createdAt, by: m.enteredBy, loc: m.locationId, n: 0, day: m.date }; b.n++;
    });
    Object.keys(buys).forEach(function (k) { add('tl_bought', 'done', buys[k]); });
    readSheet(SHEETS.PURCHASE_DAYS).forEach(function (r) { if (r.date >= from && r.date <= to && mine(r.locationId)) (r.history || [r]).forEach(function (x) { add(x.status === 'deferred' ? 'tl_buyLater' : 'tl_noBuy', 'done', { at: x.at, by: x.by, loc: r.locationId, reason: x.reason, day: r.date }); }); });
    readSheet(SHEETS.CARS).forEach(function (car) {
      (Array.isArray(car.trail) ? car.trail : []).forEach(function (x, i, t) {
        if (!x.from || !x.at || x.from < from || x.from > costDateAdd_(to, 1)) return;
        var a = i ? t[i - 1].locationId : '', b = x.locationId; if (a === b || !(mine(a) || mine(b))) return;
        add('tl_moved', 'done', { at: x.at, by: x.by, loc: mine(a) ? a : b, car: car.id, fromLoc: a, toLoc: b, day: x.from, reason: x.reason });
      });
    });
  }
  out.sort(function (a, b) { return String(a.at) < String(b.at) ? -1 : String(a.at) > String(b.at) ? 1 : 0; });
  var miss = [];
  if (from === to && from <= todayRiyadh_() && (branchDayUser_(user) || isCompanyWide_(user.role))) {
    var bd = actionBranchDayStatus_({ date: from }, user);
    (bd.branches || []).forEach(function (b) { if (place(b.locationId)) b.units.forEach(function (u) { if (u.status === 'missing' && !u.later) miss.push({ loc: b.locationId, type: u.type, id: u.id }); }); });
  }
  return { ok: true, from: from, to: to, steps: out.slice(-1500), cut: Math.max(0, out.length - 1500), missing: miss };
}
function actionListAudit_(req, user) {
  requirePerm_(user, 'audit');
  var dayRe = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
  var from = req.dateFrom ? String(req.dateFrom) : '', to = req.dateTo ? String(req.dateTo) : '';
  if ((from && !dayRe.test(from)) || (to && !dayRe.test(to))) return { ok: false, error: 'invalid_date' };
  if (from && to && from > to) return { ok: false, error: 'invalid_range' };
  var text = String(req.text || '').trim().toLowerCase();
  var userId = req.userId ? String(req.userId) : '';
  var act = req.auditAction ? String(req.auditAction) : '';
  var names = {};
  if (text) readSheet(SHEETS.USERS).forEach(function (u) { names[u.id] = String(u.name || ''); });
  var refIds = idsOfRef_(text); // a transaction's number finds what was done to it
  var rows = readSheet(SHEETS.AUDIT);
  var total = rows.length;
  rows = rows.filter(function (a) {
    var day = String(a.at || '').slice(0, 10);
    if (from && (!day || day < from)) return false;
    if (to && (!day || day > to)) return false;
    if (userId && a.userId !== userId) return false;
    if (act && a.action !== act) return false;
    if (text) {
      var hay = [a.action, names[a.userId] || '', a.detail, String(a.at || '').slice(0, 19)].join(' ').toLowerCase();
      if (hay.indexOf(text) < 0 && !refIds.some(function (x) { return hay.indexOf(x) >= 0; })) return false;
    }
    return true;
  });
  var matched = rows.length;
  var oldFirst = req.order === 'old';
  rows.sort(function (a, b) { return oldFirst ? new Date(a.at) - new Date(b.at) : new Date(b.at) - new Date(a.at); });
  var limit = Number(req.limit);
  if (limit > 0) rows = rows.slice(0, Math.min(Math.floor(limit), 2000));
  return { ok: true, audit: rows, matched: matched, total: total, refs: req.refs === true ? refsOf_(rows.map(function (a) { return a.detail; })) : undefined };
}

// ---------- Search everything (2026-10-19) ----------
// One read-only action behind the command palette (Ctrl/Cmd+K, the header's
// search icon, the phone's search sheet). It returns only what the person can
// already open on a screen, through the screens' own scope functions:
// entries by entriesScope_ (listEntries), handovers and deposits by
// handoffsScope_ (listHandoffs) plus the area requests collectionsScope_ lets
// them follow, customers for the roles whose Customers screen shows them,
// places inside their own reach, products for admin and finance, users for the
// admin alone. Matching follows the Notes-app pattern studied with REA (see
// docs/superpowers/plans/2026-10-18-global-search-report.md): normalise the
// query and each field once, every query word must be found (prefix ranks
// above substring), numbers compared without separators, amounts within a cent.
var GS_TYPES_ = ['entry', 'handoff', 'deposit', 'customer', 'place', 'product', 'user'];
var GS_ARABIC_DIGITS_ = /[٠-٩۰-۹]/g;
function gsDigits_(s) {
  return String(s == null ? '' : s).replace(GS_ARABIC_DIGITS_, function (c) {
    var n = c.charCodeAt(0); return String(n >= 0x06F0 ? n - 0x06F0 : n - 0x0660);
  });
}
// a number or code with every separator taken out: DAY-2026-000123 -> DAY2026000123
function gsCompact_(s) { return gsDigits_(s).toUpperCase().replace(/[\s\-_\/.,:#٫٬]+/g, ''); }
// a typed amount: 1,234.50 / 1234.5 / Arabic digits with the Arabic decimal sign -> 1234.5, else null
function gsAmount_(q) {
  var s = gsDigits_(q).replace(/٫/g, '.').replace(/[\s,٬]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  var n = Number(s); return isFinite(n) && n > 0 ? n : null;
}
// how well one normalised text answers the query words: 0 = not at all
function gsTextScore_(hay, words) {
  if (!hay || !words.length) return 0;
  var total = 0;
  for (var i = 0; i < words.length; i++) {
    var w = words[i], at = hay.indexOf(w);
    if (at < 0) return 0;
    if (hay === w) total += 100;
    else if (at === 0) total += 80;
    else if (/[\s\-(\/|]/.test(hay.charAt(at - 1))) total += 60;
    else total += 35;
  }
  return Math.round(total / words.length);
}
// a transaction number or code: exact, the same sequence with or without its prefix, or a part of it
function gsCodeScore_(code, qc) {
  if (!code || !qc) return 0;
  var c = gsCompact_(code);
  if (c === qc) return 100;
  var m = /^([A-Z]+)(\d{4})(\d+)$/.exec(c), qm = /^([A-Z]*)(\d+)$/.exec(qc);
  if (m && qm && (!qm[1] || qm[1] === m[1])) {
    if (String(Number(qm[2])) === String(Number(m[3]))) return 95;
    if (qm[2].length > 4 && (m[2] + m[3]).slice(-qm[2].length) === qm[2]) return 92;
  }
  var at = c.indexOf(qc);
  if (at === 0) return 70;
  if (at > 0 && qc.length >= 3) return 55;
  return 0;
}
function actionGlobalSearch_(req, user) {
  var raw = String(req.q == null ? '' : req.q).slice(0, 120);
  var want = Object.create(null), wantList = Array.isArray(req.types) ? req.types : [];
  wantList.forEach(function (t) { if (GS_TYPES_.indexOf(t) >= 0) want[t] = 1; });
  var any = !Object.keys(want).length;
  function on(t) { return any || !!want[t]; }
  var perType = Math.max(1, Math.min(Number(req.limit) || 8, 50));
  var qn = normalizeName_(gsDigits_(raw));
  if (!qn) return { ok: true, q: raw, results: [], counts: {} };
  var words = qn.split(' ').filter(function (w) { return w; });
  var qc = gsCompact_(raw), amt = gsAmount_(raw);
  var role = user.role, wide = isCompanyWide_(role);

  // English and Urdu of every name, so a Latin query finds an Arabic name
  var tr = Object.create(null);
  readSheet(SHEETS.TRANSLATIONS).forEach(function (r) {
    if (!r || !r.src) return;
    tr[String(r.src).trim()] = [r.ar, r.en, r.ur].filter(function (x) { return x; }).join(' ');
  });
  function hayOf(list) {
    return normalizeName_(gsDigits_(list.filter(function (x) { return x != null && x !== ''; }).map(function (x) {
      var s = String(x).trim(); return tr[s] ? s + ' ' + tr[s] : s;
    }).join(' | ')));
  }
  function byIdMap(rows) { var m = Object.create(null); rows.forEach(function (r) { if (r && r.id) m[r.id] = r; }); return m; }
  var users = byIdMap(readSheet(SHEETS.USERS)), locs = readSheet(SHEETS.LOCATIONS), locById = byIdMap(locs);
  var clusters = readSheet(SHEETS.CLUSTERS), cluById = byIdMap(clusters);
  function uName(id) { return id && users[id] ? users[id].name : ''; }
  function lName(id) { var l = id ? locById[id] : null; return l ? [l.name, l.city] : []; }

  var out = Object.create(null), counts = {};
  GS_TYPES_.forEach(function (t) { out[t] = []; });
  function add(type, row, j) {
    if (!j.score) return;
    row.type = type; row.score = j.score; row.how = j.how;
    out[type].push(row);
  }
  // one record: the best of its names, its numbers and its amounts
  function judge(texts, codes, amounts) {
    var best = gsTextScore_(hayOf(texts), words), how = best ? 'text' : '';
    codes.forEach(function (c) { var cs = gsCodeScore_(c, qc); if (cs > best) { best = cs; how = 'number'; } });
    if (amt != null) amounts.forEach(function (a) { if (a != null && a !== '' && Math.abs(Number(a) - amt) <= 0.0100001 && 85 > best) { best = 85; how = 'amount'; } });
    return { score: best, how: how };
  }

  if (on('entry')) {
    var inScope = entriesScope_(user), stores = byIdMap(readSheet(SHEETS.STORES)), cars = byIdMap(readSheet(SHEETS.CARS)), pos = byIdMap(readSheet(SHEETS.POS));
    var cus = byIdMap(readSheet(SHEETS.CUSTOMERS)), seen = Object.create(null);
    readSheet(SHEETS.ENTRIES).forEach(function (e) {
      if (!inScope(e)) return;
      var src = e.sourceType === 'store' ? stores[e.sourceId] : e.sourceType === 'car' ? cars[e.sourceId] : pos[e.sourceId];
      var c = e.creditCustomerId ? cus[e.creditCustomerId] : null;
      var gross = Number(e.cashSales || 0) + Number(e.posSales || 0);
      var j = judge([src && (src.name || src.label || src.plate), c && c.name, uName(e.enteredBy)].concat(lName(e.locationId)),
        [e.txNo, c && c.code], [gross, e.cashSales, e.posSales, e.creditSales, e.directDepositAmount]);
      if (!j.score) return;
      // one hit per numbered day: its lines share the number
      var key = e.txNo || e.submissionId || e.id, prev = seen[key];
      if (prev && prev.score >= j.score) return;
      if (prev) out.entry.splice(out.entry.indexOf(prev), 1);
      var row = { id: e.id, txNo: e.txNo || '', submissionId: e.submissionId || null, date: e.date, locationId: e.locationId || null, sourceType: e.sourceType, sourceId: e.sourceId,
        amount: Math.round(gross * 100) / 100, enteredBy: e.enteredBy || null, voided: !!e.voided, customerId: e.creditCustomerId || null, at: e.updatedAt || e.createdAt || '' };
      add('entry', row, j); seen[key] = row;
    });
  }
  if (on('handoff') || on('deposit')) {
    var hs = readSheet(SHEETS.HANDOFFS), hScope = handoffsScope_(user), cScope = collectionsScope_(user), hById = null;
    hs.forEach(function (h) {
      var isDep = h.kind === 'deposit', type = isDep ? 'deposit' : 'handoff';
      if (!on(type)) return;
      var ok = hScope(h);
      // the Collections screen lets a person follow area requests beyond their own handovers
      // only a request the Collections screen itself follows (followRequest_ gives null for a
      // voided or cut-over one), with the screen's own scope (review 2026-10-25)
      if (!ok && !isDep && h.kind === 'cluster_to_collector') {
        if (!hById) { hById = Object.create(null); hs.forEach(function (x) { hById[x.id] = x; }); }
        var fr = followRequest_(h, hById);
        ok = !!fr && cScope(h, fr.hops, fr.holder);
      }
      if (!ok) return;
      var area = h.clusterId && cluById[h.clusterId] ? cluById[h.clusterId].name : '';
      var mineDep = isDep && (wide || h.fromUserId === user.id);
      var j = judge([uName(h.fromUserId), uName(h.toUserId), area].concat(lName(h.locationId)),
        [h.txNo, mineDep ? h.bankReference : null], [h.amount, h.originalAmount]);
      add(type, { id: h.id, txNo: h.txNo || '', kind: h.kind, status: h.status, amount: Number(h.amount || 0), fromUserId: h.fromUserId || null, toUserId: h.toUserId || null,
        locationId: h.locationId || null, bankReference: mineDep ? (h.bankReference || '') : '', direct: !!h.direct, at: h.createdAt || '' }, j);
    });
  }
  // the Customers screen is the company-wide roles'
  if (on('customer') && wide) {
    readSheet(SHEETS.CUSTOMERS).forEach(function (c) {
      add('customer', { id: c.id, code: c.code || '', name: c.name, city: c.city || '', active: c.active !== false },
        judge([c.name, c.city], [c.code, c.vatNumber], []));
    });
  }
  if (on('place')) {
    // the branches a person works with; company-wide roles every one
    var myLoc = Object.create(null), myArea = Object.create(null);
    if (wide) { locs.forEach(function (l) { myLoc[l.id] = 1; }); clusters.forEach(function (c) { myArea[c.id] = 1; }); }
    else if (role === 'cluster_manager') {
      // clusterManagerOwnsCluster_'s rule, from the clusters already read (one pass, review 2026-10-25)
      var active = activeAreaOf_(user.id);
      clusters.forEach(function (c) { if (c.clusterManagerUserId === user.id && (!active || active === c.id)) myArea[c.id] = 1; });
      locs.forEach(function (l) { if (myArea[l.clusterId]) myLoc[l.id] = 1; });
    } else if (role === 'collector') {
      // branchCollector_'s rule: the branch's collector, else its area's (older rows)
      locs.forEach(function (l) {
        var col = l.collectorUserId || (l.clusterId && cluById[l.clusterId] ? cluById[l.clusterId].collectorUserId : null);
        if (col === user.id) myLoc[l.id] = 1;
      });
    } else {
      // collectionsScope_'s branches: his store, his car, and the store or car of any POS he holds
      var stRows = readSheet(SHEETS.STORES), carRows = readSheet(SHEETS.CARS), stById = byIdMap(stRows), carById = byIdMap(carRows);
      stRows.forEach(function (s) { if (s.storeManagerUserId === user.id && s.locationId) myLoc[s.locationId] = 1; });
      carRows.forEach(function (c) { if (c.driverUserId === user.id && c.locationId) myLoc[c.locationId] = 1; });
      readSheet(SHEETS.POS).forEach(function (p) {
        if (p.assignedUserId !== user.id) return;
        var o = p.ownerType === 'car' ? carById[p.ownerId] : stById[p.ownerId];
        if (o && o.locationId) myLoc[o.locationId] = 1;
      });
    }
    var cities = Object.create(null);
    locs.forEach(function (l) {
      if (!myLoc[l.id]) return;
      if (l.city) cities[l.city] = 1;
      add('place', { id: l.id, kind: 'location', code: l.code || '', name: l.name, city: l.city || '', clusterId: l.clusterId || null }, judge([l.name, l.city], [l.code], []));
    });
    clusters.forEach(function (c) {
      if (myArea[c.id]) add('place', { id: c.id, kind: 'cluster', code: c.code || '', name: c.name }, judge([c.name], [c.code], []));
    });
    Object.keys(cities).forEach(function (name) { add('place', { id: name, kind: 'city', name: name }, judge([name], [], [])); });
  }
  // products and users open on the admin screens: admin and finance, users the admin alone
  if (on('product') && (role === 'admin' || role === 'finance')) {
    readSheet(SHEETS.PRODUCTS).forEach(function (p) {
      add('product', { id: p.id, code: p.code || '', name: p.name || p.label || '', unitPrice: Number(p.unitPrice || 0), active: p.active !== false },
        judge([p.name, p.label], [p.code], [p.unitPrice]));
    });
  }
  if (on('user') && role === 'admin') {
    Object.keys(users).forEach(function (id) {
      var u = users[id];
      add('user', { id: u.id, code: u.code || '', name: u.name, email: u.email || '', role: u.role, active: u.active !== false },
        judge([u.name, u.email], [u.code, u.iqamaId, u.phone], []));
    });
  }
  var results = [];
  GS_TYPES_.forEach(function (t) {
    var list = out[t];
    counts[t] = list.length;
    list.sort(function (a, b) { return b.score - a.score || String(b.at || b.date || '').localeCompare(String(a.at || a.date || '')) || String(a.name || a.txNo || '').localeCompare(String(b.name || b.txNo || '')); });
    results = results.concat(list.slice(0, perType));
  });
  // the best hit first across types; the client groups them again
  results.sort(function (a, b) { return b.score - a.score; });
  return { ok: true, q: raw, results: results, counts: counts };
}

// ---------- Red flags: money still pending, per person (2026-12-06, the owner) ----------
// "the redflag for every user especially the collectors for the pending money". Read-only: for every person,
// what they hold (received, not passed on or banked), what waits for them to receive, and what they entered and
// have not handed over, each with the time it has waited. A part turns red at its own alert threshold in
// Settings (held: heldThresholdHours, the rest: staleThresholdHours) and amber at half of it; the person takes the
// worst. Requests waiting for the deputy sit on one row of their own. Same definitions as checkHeldTooLong_ and
// checkStaleHandoffs_, so this list and those alerts never disagree. Scope: company-wide roles see everyone, an
// area manager his area's branches, anyone else only himself.
function actionRedFlags_(req, user) {
  var now = Date.now(), heldMs = heldThresholdHours_() * 3600000, staleMs = staleThresholdHours_() * 3600000;
  var wide = isCompanyWide_(user.role), me = user.id, inScope;
  if (wide) inScope = function () { return true; };
  else if (user.role === 'cluster_manager') {
    var active = activeAreaOf_(me), areas = Object.create(null), locs = Object.create(null);
    managedAreas_(me).forEach(function (c) { if (!active || c.id === active) areas[c.id] = 1; });
    readSheet(SHEETS.LOCATIONS).forEach(function (l) { if (areas[l.clusterId]) locs[l.id] = 1; });
    inScope = function (locId, clusterId) { return !!((locId && locs[locId]) || (clusterId && areas[clusterId])); };
  } else inScope = null;
  var P = Object.create(null);
  function part(uid, k, amount, since) {
    if (!uid || !(Math.abs(amount) > 0.004)) return;
    if (!wide && user.role !== 'cluster_manager' && uid !== me) return;
    var p = P[uid] || (P[uid] = { userId: uid, held: null, awaiting: null, notHanded: null });
    var x = p[k] || (p[k] = { amount: 0, count: 0, since: null });
    x.amount = Math.round((x.amount + amount) * 100) / 100; x.count++;
    if (since && (!x.since || since < x.since)) x.since = since;
  }
  readSheet(SHEETS.HANDOFFS).forEach(function (h) {
    if (h.kind === 'deposit') return;
    if (inScope && !inScope(h.locationId, h.clusterId)) return;
    var amt = Number(h.amount || 0);
    if (h.status === 'confirmed' && !h.consumedBy) part(h.toUserId, 'held', amt, h.resolvedAt || h.confirmedAt || h.createdAt);
    // a request moved to another collector waits on him from the move (2026-12-15, the owner: the ARAR collector
    // was red at once for 150 old requests of two collectors who left)
    else if (h.status === 'pending') part(h.toUserId, 'awaiting', amt, h.collectorChangedAt && h.collectorChangedAt > (h.createdAt || '') ? h.collectorChangedAt : h.createdAt);
    else if (h.status === 'pending_deputy') part('_deputy', 'awaiting', amt, h.createdAt);
  });
  var open = Object.create(null);
  readSheet(SHEETS.ENTRIES).forEach(function (e) {
    if (e.voided || e.consumedBy || !e.enteredBy) return;
    if (inScope && !inScope(e.locationId, null)) return;
    (open[e.enteredBy] = open[e.enteredBy] || []).push(e);
  });
  var vh = vatHistory_();
  Object.keys(open).forEach(function (uid) {
    var list = open[uid], net = Number(computeNet_(list, vh).netCashOwed || 0), first = null;
    // a day is late from the end of that day (Riyadh), so today's own entries never count as waiting
    list.forEach(function (e) { var d = e.date ? e.date + 'T23:59:59+03:00' : e.createdAt; if (d && (!first || d < first)) first = d; });
    if (net > 0.004) part(uid, 'notHanded', net, first);
  });
  var users = Object.create(null); readSheet(SHEETS.USERS).forEach(function (u) { users[u.id] = u; });
  var RANK = { red: 2, amber: 1, ok: 0 }, rows = [];
  Object.keys(P).forEach(function (uid) {
    var p = P[uid], worst = 'ok', oldest = null, total = 0;
    ['held', 'awaiting', 'notHanded'].forEach(function (k) {
      var x = p[k]; if (!x) return;
      var lim = k === 'held' ? heldMs : staleMs, age = x.since ? now - new Date(x.since).getTime() : 0;
      x.hours = Math.max(0, Math.round(age / 360000) / 10);
      x.level = lim > 0 && age >= lim ? 'red' : lim > 0 && age >= lim / 2 ? 'amber' : 'ok';
      if (RANK[x.level] > RANK[worst]) worst = x.level;
      if (x.since && (!oldest || x.since < oldest)) oldest = x.since;
      total += x.amount;
    });
    var u = users[uid];
    p.role = uid === '_deputy' ? 'deputy_operations_manager' : (u ? u.role : '');
    p.level = worst; p.oldest = oldest; p.total = Math.round(total * 100) / 100;
    rows.push(p);
  });
  rows.sort(function (a, b) { return RANK[b.level] - RANK[a.level] || b.total - a.total; });
  return { ok: true, rows: rows, heldHours: heldThresholdHours_(), staleHours: staleThresholdHours_(), at: new Date(now).toISOString() };
}
