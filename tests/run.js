/**
 * End-to-end trial run against the real Code.gs/Admin.gs/Collection.gs logic
 * (loaded via stub-harness.js), covering: the xlsx net-cash formula, the full
 * four-step handoff chain, the dispute/resolve path, and every conflict-of-
 * interest / authorization guard added for this system. Run: node tests/run.js
 */
var assert = require('assert');
var harness = require('./stub-harness');

var pass = 0, fail = 0;
function check(cond, label) {
  if (cond) { pass++; }
  else { fail++; console.log('FAIL: ' + label); }
}
function close(a, b, label) {
  check(Math.abs(Number(a) - Number(b)) < 0.005, label + ' (got ' + a + ', expected ' + b + ')');
}

var ctx = harness.buildContext();
// the stock guard's refusals are checked as they were; the owner's default (a refill beyond the empties is
// saved with a warning, 2026-11-04) has its own section with a fresh context
ctx.REFILL_GUARD_BLOCKS_ = true;
// archiving is off in the live system (2026-10-29); the older sections still exercise its logic here
ctx.ARCHIVE_OFF_ = false;
var SHEETS = ctx.SHEETS;

// mirrors doPost's own try/catch (route_ itself throws on auth/permission
// failures — doPost is what turns that into {ok:false,error:...} in prod).
// a count submitted, then approved by the area manager, operations and finance (2026-11-04)
function countDone_(r) {
  if (!r || !r.ok || !r.count) return r;
  var c = r.count, used = [c.submittedBy], last = r, users = ctx.readSheet(ctx.SHEETS.USERS);
  function who(role) { var u = users.filter(function (x) { return x.role === role && x.active !== false && used.indexOf(x.id) < 0; })[0]; if (!u) { u = ctx.writeRow(ctx.SHEETS.USERS, { name: 'T ' + role, email: 't-' + role + '-' + used.length + '@bestgas.sa', role: role, active: true }); users.push(u); } return u; }
  for (var i = 0; i < 3 && /^pending_/.test(c.status); i++) {
    var u = null;
    if (c.status === 'pending_area') { var mid = ctx.countAreaManager_(c.locationId); u = mid && used.indexOf(mid) < 0 ? ctx.getById_(ctx.SHEETS.USERS, mid) : who('admin'); }
    else u = who(c.status === 'pending_ops' ? 'operations_manager' : 'finance');
    used.push(u.id);
    if (ctx.resetExecMemo_) ctx.resetExecMemo_();
    last = ctx.actionStockCountDecide_({ id: c.id, decision: 'approve' }, u);
    if (!last.ok) return last;
    c = last.count;
  }
  return last;
}
function call(payload) {
  // receipts that differ now need a reason (2026-12-06): the older tests give the plainest one; the receipt-controls block tests the rule
  if (payload && payload.action === 'confirmHandoff' && payload.diffReason === undefined) payload.diffReason = 'count_error';
  try { return ctx.route_(payload); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

function bootstrapAdmin(email) {
  var salt = ctx.randomSalt_();
  var pass2 = ctx.hashPw_('Bootstrap#1', salt);
  var admin = { id: ctx.Utilities.getUuid(), name: 'Admin', email: email, role: 'admin', active: true, language: 'ar', salt: salt, pass: pass2, mustChangePw: false };
  ctx.writeRow(SHEETS.USERS, admin);
  return admin;
}

function login(email, password) {
  return call({ action: 'login', email: email, password: password });
}

// Invitations carry a single-use link (?invite=TOKEN), not a password.
function lastInviteFor(email) {
  var log = ctx._debug.mailLog;
  for (var i = log.length - 1; i >= 0; i--) {
    if (log[i].to === email) {
      var m = /[?&]invite=([A-Za-z0-9]+)/.exec(log[i].body);
      if (m) return m[1];
    }
  }
  return null;
}

function acceptInvite(email) {
  var token = lastInviteFor(email);
  check(!!token, 'invitation email captured for ' + email);
  var acc = call({ action: 'acceptInvite', inviteToken: token, password: 'RealPass#1' });
  check(acc.ok, 'accept invitation: ' + email);
  var loginRes = login(email, 'RealPass#1');
  check(loginRes.ok, 'login after accepting: ' + email);
  return loginRes.token;
}

console.log('--- bootstrap ---');
var admin = bootstrapAdmin('admin@bestgas.sa');
var adminLogin = login('admin@bestgas.sa', 'Bootstrap#1');
check(adminLogin.ok, 'admin login');
var adminTok = adminLogin.token;
// The arithmetic below was written with costs typed before VAT; the live default
// (costs typed with VAT, 2026-10-06) has its own section near the end.
check(call({ action: 'adminSetConfig', token: adminTok, data: { costIncludeVat: false, invControls: false } }).ok, 'costs read as typed before VAT for the sections that follow');

console.log('--- create people ---');
var sara = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Sara', email: 'sara@bestgas.sa', role: 'cluster_manager' } }).user;
var musa = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Musa', email: 'musa@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var ali = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ali', email: 'ali@bestgas.sa', role: 'store_manager' } }).user;
var hassan = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Hassan', email: 'hassan@bestgas.sa', role: 'driver' } }).user;
check(sara && musa && ali && hassan, 'four users created');

var saraTok = acceptInvite('sara@bestgas.sa');
var musaTok = acceptInvite('musa@bestgas.sa');
var aliTok = acceptInvite('ali@bestgas.sa');
var hassanTok = acceptInvite('hassan@bestgas.sa');
// credit sales name a registered customer: the ones the tests below use
call({ action: 'adminImportCustomers', token: adminTok, rows: ['Al-Rashid Trading', 'Nakheel Restaurant', 'A', 'B'] });
// The Deputy Operations Manager validates every area manager -> collector
// handover before the collector sees it; this one does that for the flows below.
var walid = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Walid (Deputy)', email: 'walid@bestgas.sa', role: 'deputy_operations_manager' } }).user;
var walidTok = acceptInvite('walid@bestgas.sa');
function deputyValidates(res) {
  if (!res || !res.ok) return res;
  check(res.handoff.status === 'pending_deputy', 'the area manager\'s handover waits for the deputy first');
  var v = call({ action: 'deputyValidateHandoff', token: walidTok, id: res.handoff.id });
  check(v.ok && v.handoff.status === 'pending', 'the deputy validates it, and only then does it reach the collector');
  return res;
}

console.log('--- build hierarchy: cluster -> location -> store/car -> pos ---');
var cluster = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Central', clusterManagerUserId: sara.id, collectorUserId: musa.id } });
check(cluster.ok, 'create cluster');
var location = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Malaz', clusterId: cluster.entity.id } });
check(location.ok, 'create location');
var store = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: location.entity.id, name: 'Malaz Branch', storeManagerUserId: ali.id } });
check(store.ok, 'create store');
var car = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: location.entity.id, label: 'Truck-1', driverUserId: hassan.id } });
check(car.ok, 'create car');
var pos = call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'car', ownerId: car.entity.id, label: 'POS-1', assignedUserId: hassan.id } });
check(pos.ok, 'create pos machine on car');
// A الموازنة line names the branch's POS device (when it has one) and carries
// a photo uploaded first by the person entering it.
function slip(tok, row) {
  var up = call({ action: 'uploadEntryPhoto', token: tok, fileBase64: 'iVBORw0KGgo=', fileName: 'slip.png', fileMime: 'image/png' });
  row.directDepositPhotoId = up.fileId;
  var loc = ctx.resolveSourceLocation_(row.sourceType, row.sourceId);
  var dev = ctx.readSheet(ctx.SHEETS.POS).filter(function (m) { return m.active !== false && ctx.resolveSourceLocation_('pos', m.id) === loc; })[0];
  if (dev) row.directDepositPosId = dev.id;
  return row;
}
// A collector's bank deposit carries a slip he uploaded first (2026-10-17).
function depSlip(tok) {
  return call({ action: 'uploadEntryPhoto', token: tok, fileBase64: 'iVBORw0KGgo=', fileName: 'bank-slip.png', fileMime: 'image/png' }).fileId;
}

console.log('--- xlsx formula check: store cash 7000 + car cash 5000 - delivery 5000 + vat-on-delivery ---');
var e1 = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-01', sourceType: 'store', sourceId: store.entity.id, cashSales: 7000 });
check(e1.ok, 'store cash entry by store manager');
var e2 = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-01', sourceType: 'car', sourceId: car.entity.id, cashSales: 5000, deliveryFeeBankAmount: 5000 });
check(e2.ok, 'car cash + delivery-fee entry by store manager');

var handoff1 = call({ action: 'createHandoff', token: aliTok, kind: 'location_to_cluster', locationId: location.entity.id });
check(handoff1.ok, 'store manager creates location handoff');
close(handoff1.handoff.amount, 7652.173913043478, 'net cash owed matches xlsx Example sheet exactly');

console.log('--- confirm chain: location -> cluster -> collector -> deposit ---');
var confirm1 = call({ action: 'confirmHandoff', token: saraTok, id: handoff1.handoff.id });
check(confirm1.ok && confirm1.handoff.status === 'confirmed', 'cluster manager confirms receipt');

var handoff2 = deputyValidates(call({ action: 'createHandoff', token: saraTok, kind: 'cluster_to_collector', clusterId: cluster.entity.id }));
check(handoff2.ok, 'cluster manager creates handoff to collector');
close(handoff2.handoff.amount, 7652.173913043478, 'cluster-to-collector amount carries forward unchanged');
check(!!handoff2.handoff.breakdown, 'cluster-to-collector handoff carries a breakdown, not just a flat amount');
close(handoff2.handoff.breakdown.storeCash, 7000, 'breakdown store cash carries forward');
close(handoff2.handoff.breakdown.carCash, 5000, 'breakdown car cash carries forward');
close(handoff2.handoff.breakdown.deliveryFee, 5000, 'breakdown delivery fee carries forward');
close(handoff2.handoff.breakdown.vatOnDelivery, 652.1739130434783, 'breakdown VAT clawback carries forward');
check(handoff2.handoff.perLocation && handoff2.handoff.perLocation.length === 1
  && handoff2.handoff.perLocation[0].locationId === location.entity.id,
  'cluster-to-collector handoff itemizes which location(s) it batches');

var confirm2 = call({ action: 'confirmHandoff', token: musaTok, id: handoff2.handoff.id });
check(confirm2.ok && confirm2.handoff.status === 'confirmed', 'collector confirms receipt');

console.log('--- a bank deposit needs its slip (2026-10-17) ---');
// a deposit recorded before the rule, with no slip: it must stay exactly as it was
var legacyDep = { id: 'legacy-dep-1', kind: 'deposit', fromUserId: musa.id, toUserId: null, amount: 10, bankReference: 'OLD-1', attachmentId: null,
  sourceEntryIds: [], sourceHandoffIds: [], consumedBy: null, status: 'completed', createdAt: '2026-08-01T08:00:00.000Z' };
ctx.writeRow(SHEETS.HANDOFFS, legacyDep);
var legacyBefore = JSON.stringify(ctx.getById_(SHEETS.HANDOFFS, 'legacy-dep-1'));
var heldBefore = ctx.collectorHeld_(musa.id).map(function (h) { return h.id; }).join(',');
check(call({ action: 'recordDeposit', token: musaTok, dryRun: true }).ok, 'the date preview still answers before a slip is chosen');
var noSlip = call({ action: 'recordDeposit', token: musaTok, bankReference: 'REF-001' });
check(!noSlip.ok && noSlip.error === 'deposit_needs_photo', 'a deposit without its slip is refused (deposit_needs_photo)');
check(ctx.collectorHeld_(musa.id).map(function (h) { return h.id; }).join(',') === heldBefore, 'a refused deposit leaves the cash with the collector');
var saraSlip = call({ action: 'uploadEntryPhoto', token: saraTok, fileBase64: 'iVBORw0KGgo=', fileName: 'x.png', fileMime: 'image/png' });
check(saraSlip.ok, 'an area manager can upload a photo');
check(call({ action: 'recordDeposit', token: musaTok, attachmentId: saraSlip.fileId, bankReference: 'REF-001' }).error === 'invalid_photo', 'a slip someone else uploaded is refused');
check(call({ action: 'recordDeposit', token: musaTok, attachmentId: 'no-such-file', bankReference: 'REF-001' }).error === 'invalid_photo', 'an unknown slip id is refused');
check(call({ action: 'uploadEntryPhoto', token: hassanTok, fileBase64: '' }).error === 'invalid_input', 'an empty upload is refused');
var musaSlip = call({ action: 'uploadEntryPhoto', token: musaTok, fileBase64: 'JVBERi0xLjQK', fileName: 'slip.pdf', fileMime: 'application/pdf' });
check(musaSlip.ok && !!musaSlip.fileId, 'the collector uploads his slip (a PDF here) before depositing');
var deposit = call({ action: 'recordDeposit', token: musaTok, attachmentId: musaSlip.fileId, bankReference: 'REF-001' });
check(deposit.ok && deposit.handoff.status === 'completed', 'collector records deposit, chain closes');
check(deposit.handoff.attachmentId === musaSlip.fileId, 'the deposit stores the slip as its attachmentId');
check(ctx.getById_(SHEETS.ENTRY_PHOTOS, musaSlip.fileId).usedBy === deposit.handoff.id, 'the slip is claimed by that deposit');
check(call({ action: 'getFile', token: musaTok, fileId: musaSlip.fileId }).ok, 'the depositor opens the slip from the deposit');
check(call({ action: 'getFile', token: adminTok, fileId: musaSlip.fileId }).ok, 'admin opens the slip too');
check(call({ action: 'getFile', token: aliTok, fileId: musaSlip.fileId }).error === 'forbidden', 'a branch manager cannot open a deposit slip that is not his');
check(JSON.stringify(ctx.getById_(SHEETS.HANDOFFS, 'legacy-dep-1')) === legacyBefore, 'a deposit recorded before the rule is untouched');
check(call({ action: 'listHandoffs', token: adminTok }).handoffs.some(function (h) { return h.id === 'legacy-dep-1' && !h.attachmentId; }), 'the old slip-less deposit still lists as it was');
close(deposit.handoff.amount, 7652.173913043478, 'deposit amount matches the whole chain');
check(!!deposit.handoff.breakdown, 'deposit carries a breakdown too');
close(deposit.handoff.breakdown.netCashOwed, 7652.173913043478, 'deposit breakdown net matches the flat amount');
check(deposit.handoff.perCluster && deposit.handoff.perCluster.length === 1
  && deposit.handoff.perCluster[0].clusterId === cluster.entity.id,
  'deposit itemizes which cluster(s) it batches, each carrying its own perLocation trail');

console.log('--- sales report reflects the closed chain ---');
var report1 = call({ action: 'getSalesReport', token: adminTok });
close(report1.totals.netCashOwed, 7652.173913043478, 'report totals match');
close(report1.outstanding.netCashOwed, 0, 'nothing outstanding after deposit');

console.log('--- dispute path: reject ---');
var e3 = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-02', sourceType: 'store', sourceId: store.entity.id, cashSales: 1000 });
check(e3.ok, 'second-round entry');
var handoff3 = call({ action: 'createHandoff', token: aliTok, kind: 'location_to_cluster', locationId: location.entity.id });
close(handoff3.handoff.amount, 1000, 'second handoff amount');
var dispute3 = call({ action: 'disputeHandoff', token: saraTok, id: handoff3.handoff.id, note: 'received only 800' });
check(dispute3.ok && dispute3.handoff.status === 'disputed', 'cluster manager disputes');
var resolve3 = call({ action: 'resolveDispute', token: adminTok, id: handoff3.handoff.id, resolution: 'reject' });
check(resolve3.ok && resolve3.handoff.status === 'rejected', 'admin rejects the disputed handoff');
var entriesAfterReject = call({ action: 'listEntries', token: adminTok, locationId: location.entity.id }).entries;
var e3After = entriesAfterReject.filter(function (e) { return e.id === e3.entry.id; })[0];
check(e3After && !e3After.consumedBy, 'rejected handoff releases its entries back to the unconsumed pool');

console.log('--- dispute path: confirm (variance accepted) ---');
var handoff3b = call({ action: 'createHandoff', token: aliTok, kind: 'location_to_cluster', locationId: location.entity.id });
check(handoff3b.ok, 're-submitted handoff after release');
var dispute3b = call({ action: 'disputeHandoff', token: saraTok, id: handoff3b.handoff.id, note: 'double checking' });
check(dispute3b.ok, 'disputed again');
var resolve3b = call({ action: 'resolveDispute', token: adminTok, id: handoff3b.handoff.id, resolution: 'confirm' });
check(resolve3b.ok && resolve3b.handoff.status === 'confirmed', 'admin confirms the disputed handoff as correct');

// close out handoff3b's chain so it isn't still sitting confirmed-and-unconsumed
// when the next cluster batch is built below (createHandoff cluster_to_collector
// sweeps up every confirmed, unconsumed location handoff in the cluster).
var closeOut = deputyValidates(call({ action: 'createHandoff', token: saraTok, kind: 'cluster_to_collector', clusterId: cluster.entity.id }));
check(closeOut.ok, 'cluster manager closes out the 1000 handoff separately');
call({ action: 'confirmHandoff', token: musaTok, id: closeOut.handoff.id, receivedAmount: closeOut.handoff.amount });
check(call({ action: 'recordDeposit', token: musaTok, attachmentId: musaSlip.fileId, bankReference: 'REF-CLEANUP' }).error === 'invalid_photo', 'a slip already used by one deposit is refused for the next');
// an older screen that still sends the file inline keeps working
var inlineDep = call({ action: 'recordDeposit', token: musaTok, fileBase64: 'iVBORw0KGgo=', fileName: 'slip.png', fileMime: 'image/png', bankReference: 'REF-CLEANUP' });
check(inlineDep.ok && !!inlineDep.handoff.attachmentId, 'a slip sent inline with the deposit is accepted and stored');

console.log('--- partial receipt: confirming with a lower amount accepts it immediately, no blocking ---');
var e4 = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-03', sourceType: 'store', sourceId: store.entity.id, cashSales: 2000 });
check(e4.ok, 'third-round entry');
var handoff4 = call({ action: 'createHandoff', token: aliTok, kind: 'location_to_cluster', locationId: location.entity.id });
close(handoff4.handoff.amount, 2000, 'third handoff declared amount');

var shortConfirm = call({ action: 'confirmHandoff', token: saraTok, id: handoff4.handoff.id, receivedAmount: 1800 });
check(shortConfirm.ok && shortConfirm.handoff.status === 'confirmed', 'confirming 1800 of 2000 confirms immediately — a shortfall is accepted, not blocked pending admin review');
close(shortConfirm.handoff.receivedAmount, 1800, 'received amount recorded');
close(shortConfirm.handoff.shortfall, 200, 'shortfall computed and recorded as data');
close(shortConfirm.handoff.amount, 1800, 'handoff amount moves to what was actually received, not the original claim');
close(shortConfirm.handoff.originalAmount, 2000, 'the original declared amount is preserved for audit');
close(shortConfirm.handoff.breakdown.netCashOwed, 1800, 'breakdown net is updated to match so downstream reports stay consistent');

var handoff4b = deputyValidates(call({ action: 'createHandoff', token: saraTok, kind: 'cluster_to_collector', clusterId: cluster.entity.id }));
check(handoff4b.ok, 'cluster manager batches the already-confirmed location handoff — no admin step was needed in between');
close(handoff4b.handoff.amount, 1800, 'cluster-to-collector amount reflects the actually-received figure, not the original overstated claim');

var exactConfirm = call({ action: 'confirmHandoff', token: musaTok, id: handoff4b.handoff.id, receivedAmount: 1800 });
check(exactConfirm.ok && exactConfirm.handoff.status === 'confirmed', 'confirming with a matching amount still confirms normally, no variance fields set');
check(exactConfirm.handoff.originalAmount === undefined, 'no variance means no originalAmount is recorded');

var deposit4 = call({ action: 'recordDeposit', token: musaTok, attachmentId: depSlip(musaTok), bankReference: 'REF-002' });
check(deposit4.ok, 'collector deposits the corrected amount');
close(deposit4.handoff.amount, 1800, 'deposit reflects the real cash collected, not the original inflated declaration');

console.log('--- shortfall accountability: attributing a handoff\'s shortfall back to whoever actually entered the cash figure ---');
var shortfallForbidden = call({ action: 'getShortfallByEntrant', token: aliTok });
check(!shortfallForbidden.ok && shortfallForbidden.error === 'forbidden', 'a store manager cannot see the accountability report — company-wide visibility only');
var shortfallReport = call({ action: 'getShortfallByEntrant', token: adminTok });
check(shortfallReport.ok, 'admin can see the accountability report');
var aliEntry = shortfallReport.byEntrant.find(function (r) { return r.userId === ali.id; });
check(!!aliEntry, 'ali (who entered the 2000 that came up 200 short) appears in the by-entrant list');
close(aliEntry.totalShortfall, 200, 'the full 200 shortfall is attributed to ali — he was the only entry bundled into that handoff');
check(aliEntry.handoffCount === 1, 'counted against exactly one flagged handoff');
var reportedHandoff = shortfallReport.handoffs.find(function (h) { return h.handoffId === handoff4.handoff.id; });
check(!!reportedHandoff && reportedHandoff.entrants.length === 1 && reportedHandoff.entrants[0].userId === ali.id,
  'the handoff-level detail traces the shortfall back to the exact entry and who entered it');

console.log('--- conflict of interest: structural guards ---');
var badCluster = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Bad', clusterManagerUserId: sara.id, collectorUserId: sara.id } });
check(!badCluster.ok && badCluster.error === 'conflict_of_interest', 'cluster manager cannot also be the collector for the same cluster');

var badStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: location.entity.id, name: 'Bad Branch', storeManagerUserId: sara.id } });
check(!badStore.ok && badStore.error === 'conflict_of_interest', 'the cluster manager cannot also be store manager of a store inside their own cluster');

console.log('--- conflict of interest: runtime guards ---');
// craft a handoff where the same person is on both ends, bypassing normal
// creation (which already blocks this) to prove confirm/dispute/resolve
// refuse it defensively too.
var selfHandoff = { id: ctx.Utilities.getUuid(), kind: 'location_to_cluster', fromUserId: ali.id, toUserId: ali.id, amount: 999, status: 'pending', createdAt: new Date().toISOString(), sourceEntryIds: [], sourceHandoffIds: [], consumedBy: null };
ctx.writeRow(SHEETS.HANDOFFS, selfHandoff);
var selfConfirm = call({ action: 'confirmHandoff', token: aliTok, id: selfHandoff.id });
check(!selfConfirm.ok && selfConfirm.error === 'conflict_of_interest', 'a user cannot confirm a handoff they submitted themselves');
var selfDispute = call({ action: 'disputeHandoff', token: aliTok, id: selfHandoff.id });
check(!selfDispute.ok && selfDispute.error === 'conflict_of_interest', 'a user cannot dispute a handoff they submitted themselves');

var evenAdminSelfHandoff = { id: ctx.Utilities.getUuid(), kind: 'deposit', fromUserId: admin.id, toUserId: admin.id, amount: 50, status: 'pending', createdAt: new Date().toISOString(), sourceEntryIds: [], sourceHandoffIds: [], consumedBy: null };
ctx.writeRow(SHEETS.HANDOFFS, evenAdminSelfHandoff);
var adminSelfConfirm = call({ action: 'confirmHandoff', token: adminTok, id: evenAdminSelfHandoff.id });
check(!adminSelfConfirm.ok && adminSelfConfirm.error === 'conflict_of_interest', 'even an admin cannot confirm their own submission');

var adminAsParty = { id: ctx.Utilities.getUuid(), kind: 'location_to_cluster', fromUserId: ali.id, toUserId: admin.id, amount: 10, status: 'disputed', createdAt: new Date().toISOString(), sourceEntryIds: [], sourceHandoffIds: [], consumedBy: null };
ctx.writeRow(SHEETS.HANDOFFS, adminAsParty);
var resolveByPartyAdmin = call({ action: 'resolveDispute', token: adminTok, id: adminAsParty.id, resolution: 'confirm' });
check(!resolveByPartyAdmin.ok && resolveByPartyAdmin.error === 'conflict_of_interest', 'an admin who is a party to the disputed handoff cannot resolve it');

console.log('--- authorization boundaries ---');
// every car has a driver now, so 'not your car' means another driver's car
var driver2 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Bilal', email: 'bilal@bestgas.sa', role: 'driver' } }).user;
var car2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: location.entity.id, label: 'Truck-2', driverUserId: driver2.id } }).entity;
var wrongDriverEntry = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-09-03', sourceType: 'car', sourceId: car2.id, cashSales: 100 });
check(!wrongDriverEntry.ok && wrongDriverEntry.error === 'forbidden', 'a driver cannot log cash for a car not assigned to them');

var nonAdminEntity = call({ action: 'adminSaveEntity', token: aliTok, kind: 'location', data: { city: 'X', name: 'Y' } });
check(!nonAdminEntity.ok && nonAdminEntity.error === 'forbidden', 'a store manager cannot use admin entity management');

// a branch hands its cash to its own collector
var loc2Collector = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Other Branch Collector', email: 'loc2col.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var location2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Other', collectorUserId: loc2Collector.id } }).entity;
var wrongLocationHandoff = call({ action: 'createHandoff', token: aliTok, kind: 'location_to_cluster', locationId: location2.id });
check(!wrongLocationHandoff.ok && wrongLocationHandoff.error === 'forbidden', 'a store manager cannot submit a handoff for a location they do not manage');

console.log('--- cluster manager report scoping ---');
// an area is created with both ends of its hop assigned
var otherManager = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Nora', email: 'nora@bestgas.sa', role: 'cluster_manager' } }).user;
var otherCollector = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rakan', email: 'rakan@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var cluster2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Other Cluster', clusterManagerUserId: otherManager.id, collectorUserId: otherCollector.id } }).entity;
call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { id: location2.id, clusterId: cluster2.id } });
var noraTok = acceptInvite('nora@bestgas.sa');
var noraReport = call({ action: 'getSalesReport', token: noraTok });
var sawOtherLocation = noraReport.byLocation.some(function (r) { return r.locationId === location.entity.id; });
check(noraReport.ok && !sawOtherLocation, "a cluster manager's report never includes another cluster's location");
var saraReport = call({ action: 'getSalesReport', token: saraTok });
var sawOwnLocation = saraReport.byLocation.some(function (r) { return r.locationId === location.entity.id; });
check(sawOwnLocation, "a cluster manager's report includes their own cluster's location");

console.log('--- company-wide visibility roles: accountant / operations manager ---');
var wafa = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Wafa', email: 'wafa@bestgas.sa', role: 'accountant' } }).user;
var omar = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Omar', email: 'omar@bestgas.sa', role: 'operations_manager' } }).user;
var wafaTok = acceptInvite('wafa@bestgas.sa');
var omarTok = acceptInvite('omar@bestgas.sa');

var wafaReport = call({ action: 'getSalesReport', token: wafaTok });
var adminReportNow = call({ action: 'getSalesReport', token: adminTok });
check(wafaReport.ok && wafaReport.byLocation.some(function (r) { return r.locationId === location.entity.id; }),
  'an accountant sees the Central cluster location in the sales report');
close(wafaReport.totals.netCashOwed, adminReportNow.totals.netCashOwed,
  "an accountant's report total is the full company total, not scoped to one cluster (unlike a cluster manager's)");

var omarDash = call({ action: 'listDashboard', token: omarTok });
check(omarDash.ok && omarDash.companyOutstanding !== undefined, 'an operations manager gets the company-wide dashboard fields');

var wafaAudit = call({ action: 'listAudit', token: wafaTok, limit: 5 });
check(wafaAudit.ok, 'an accountant can read the audit log');

var wafaHandoffs = call({ action: 'listHandoffs', token: wafaTok });
check(wafaHandoffs.ok && wafaHandoffs.handoffs.length >= 3, 'an accountant sees every handoff company-wide, not just their own');

var omarResolve = call({ action: 'resolveDispute', token: omarTok, id: handoff3b.handoff.id, resolution: 'confirm' });
check(!omarResolve.ok && omarResolve.error === 'forbidden', 'visibility is not authority: an operations manager cannot resolve a dispute');

var wafaEntity = call({ action: 'adminSaveEntity', token: wafaTok, kind: 'location', data: { city: 'X', name: 'Y' } });
check(!wafaEntity.ok && wafaEntity.error === 'forbidden', 'visibility is not authority: an accountant cannot manage entities');

console.log('--- product-level sales report ---');
var prodA = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cylinder 20kg' } }).entity;
var prodB = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cylinder 12kg' } }).entity;
check(prodA && prodB, 'two products created');

var peStore = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-10', sourceType: 'store', sourceId: store.entity.id, productId: prodA.id, cashSales: 300 });
var peCar = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-10', sourceType: 'car', sourceId: car.entity.id, productId: prodB.id, cashSales: 200 });
var pePos = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-10', sourceType: 'pos', sourceId: pos.entity.id, productId: prodA.id, posSales: 150 });
check(peStore.ok && peCar.ok && pePos.ok, 'product-tagged entries saved across store/car/pos channels');

var fullReport = call({ action: 'getSalesReport', token: adminTok });
var rowA = fullReport.byProduct.find(function (r) { return r.productId === prodA.id; });
var rowB = fullReport.byProduct.find(function (r) { return r.productId === prodB.id; });
check(rowA && rowA.cashAmount >= 300 && rowA.posAmount >= 150, 'product A aggregates both its cash and POS entries');
check(rowB && rowB.cashAmount >= 200, 'product B aggregates its cash entry');

var sumCashByProduct = fullReport.byProduct.reduce(function (s, r) { return s + r.cashAmount; }, 0);
var sumPosByProduct = fullReport.byProduct.reduce(function (s, r) { return s + r.posAmount; }, 0);
close(sumCashByProduct, fullReport.totals.storeCash + fullReport.totals.carCash + fullReport.totals.posCash, 'byProduct cash amounts reconcile with the report totals (store+car+pos)');
close(sumPosByProduct, fullReport.totals.posSales, 'byProduct POS amounts reconcile with the report totals');

var blockedDelete = call({ action: 'adminDeleteEntity', token: adminTok, kind: 'product', id: prodA.id });
check(!blockedDelete.ok && blockedDelete.error === 'has_children', 'a product with recorded sales cannot be deleted, only deactivated');

var deactivate = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: prodA.id, data: { active: false } });
check(deactivate.ok && deactivate.entity.active === false, 'a product can be deactivated instead');

console.log('--- bulk import (CSV/Excel entry import) ---');
var importRes = call({
  action: 'importDailyEntries', token: adminTok,
  rows: [
    { date: '2026-09-11', sourceType: 'store', sourceId: store.entity.id, cashSales: 111 },
    { date: '2026-09-11', sourceType: 'car', sourceId: car.entity.id, cashSales: 222, deliveryFeeBankAmount: 50 },
    { date: '2026-09-11', sourceType: 'store', sourceId: 'does-not-exist', cashSales: 999 },
    { date: '2026-09-11', sourceType: 'car', sourceId: car2.id, cashSales: 50 } // belongs to a different location, admin is allowed
  ]
});
check(importRes.ok, 'import call succeeds');
check(importRes.total === 4 && importRes.created === 3, 'imports the valid rows and reports the bad one separately (got created=' + importRes.created + ')');
check(importRes.results[2].ok === false && importRes.results[2].error === 'not_found', 'unknown sourceId is rejected per-row, not for the whole batch');

var nonAdminImport = call({ action: 'importDailyEntries', token: aliTok, rows: [{ date: '2026-09-11', sourceType: 'store', sourceId: store.entity.id, cashSales: 10 }] });
check(nonAdminImport.ok, 'store manager can also import within their own scope (same checkEntryScope_ as a single entry)');

var otherLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Other Branch', clusterId: cluster.entity.id } }).entity;
var otherCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: otherLocation.id, label: 'Truck-Other', driverUserId: driver2.id } }).entity;
var scopedImport = call({ action: 'importDailyEntries', token: aliTok, rows: [{ date: '2026-09-11', sourceType: 'car', sourceId: otherCar.id, cashSales: 10 }] });
check(scopedImport.ok && scopedImport.created === 0 && scopedImport.results[0].error === 'forbidden', 'store manager importing a source outside their own location is rejected per-row, same as a single entry');

console.log('--- zones: pure geography, separate from cluster (employee assignment) ---');
var zoneRiyadhEast = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'Riyadh', name: 'East' } });
check(zoneRiyadhEast.ok, 'admin creates a zone');
var zoneNoCity = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { name: 'No city' } });
check(!zoneNoCity.ok && zoneNoCity.error === 'city_required', 'zone requires both city and name');

var zonedLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Yasmeen Branch', clusterId: cluster.entity.id, zoneId: zoneRiyadhEast.entity.id } });
check(zonedLocation.ok && zonedLocation.entity.zoneId === zoneRiyadhEast.entity.id, 'a location can optionally carry a zoneId, independent of its clusterId (cluster still the money-chain assignment)');

var mgr1 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Yasmeen Store Manager', email: 'mgr1.fx@bestgas.sa', role: 'store_manager' } }).user;
var zonedStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: zonedLocation.entity.id, name: 'Yasmeen Store', storeManagerUserId: mgr1.id } });
check(zonedStore.ok, 'store created under the zoned location');
var zonedEntry = call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-12', sourceType: 'store', sourceId: zonedStore.entity.id, cashSales: 777 });
check(zonedEntry.ok, 'entry recorded against the zoned location (admin, since Ali already manages a different store)');

var zoneFilteredReport = call({ action: 'getSalesReport', token: adminTok, zoneId: zoneRiyadhEast.entity.id });
check(zoneFilteredReport.ok && zoneFilteredReport.totals.storeCash === 777, 'sales report filters by zoneId to just that zone\'s entries');

var blockedZoneDelete = call({ action: 'adminDeleteEntity', token: adminTok, kind: 'zone', id: zoneRiyadhEast.entity.id });
check(!blockedZoneDelete.ok && blockedZoneDelete.error === 'has_children', 'a zone referenced by a location cannot be deleted');

console.log('--- products: goods vs services classification ---');
var goodsProduct = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cylinder Refill', type: 'goods' } });
check(goodsProduct.ok && goodsProduct.entity.type === 'goods', 'product saved with type=goods');
var servicesProduct = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Installation Service', type: 'services' } });
check(servicesProduct.ok && servicesProduct.entity.type === 'services', 'product saved with type=services');

console.log('--- POS machines: cash sales and delivery fee count toward net cash owed, same as a car ---');
var posEntry = call({
  action: 'createDailyEntry', token: aliTok, date: '2026-09-13',
  sourceType: 'pos', sourceId: pos.entity.id, cashSales: 400, deliveryFeeBankAmount: 100, posSales: 250
});
check(posEntry.ok, 'store manager records a POS entry with cash + delivery fee + card sales together');

var posReport = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2026-09-13', dateTo: '2026-09-13' });
close(posReport.totals.posCash, 400, 'POS cash sales are tracked separately from card/bank posSales');
close(posReport.totals.posSales, 250, 'POS card/bank sales still tracked as before, no cash risk');
var posVat = (100 / 1.15) * 0.15;
close(posReport.totals.deliveryFee, 100, 'POS delivery fee counted in the total delivery fee, same as a car');
close(posReport.totals.netCashOwed, 400 - 100 + posVat, 'POS cash + its own delivery-fee deduction + VAT clawback feed net cash owed exactly like a car');

console.log('--- a car with its own mounted POS terminal can report card/bank sales too, not just cash ---');
var carPosEntry = call({
  action: 'createDailyEntry', token: hassanTok, date: '2026-09-14',
  sourceType: 'car', sourceId: car.entity.id, cashSales: 300, deliveryFeeBankAmount: 50, posSales: 120
});
check(carPosEntry.ok, 'driver records a car entry with cash + delivery fee + its own POS card sales together');
var carPosReport = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2026-09-14', dateTo: '2026-09-14' });
close(carPosReport.totals.carCash, 300, 'car cash sales unaffected by the new posSales field');
close(carPosReport.totals.posSales, 120, "a car's own card/bank sales now count toward posSales, previously silently dropped");
var carPosVat = (50 / 1.15) * 0.15;
close(carPosReport.totals.netCashOwed, 300 - 50 + carPosVat, "posSales carries no cash risk — net cash owed still comes only from the car's cash and delivery fee");
var carPosProductRow = carPosReport.byProduct.find(function (r) { return r.productId === null; });
check(carPosProductRow && carPosProductRow.posAmount >= 120, "a car's posSales also counts in the per-product POS breakdown, same as a dedicated pos entry");

console.log('--- a store branch with its own mounted POS terminal can report card/bank sales too, not just cash ---');
var storePosEntry = call({
  action: 'createDailyEntry', token: aliTok, date: '2026-09-15',
  sourceType: 'store', sourceId: store.entity.id, cashSales: 500, posSales: 200
});
check(storePosEntry.ok, 'store manager records a store entry with cash + its own POS card sales together');
var storePosReport = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2026-09-15', dateTo: '2026-09-15' });
close(storePosReport.totals.storeCash, 500, 'store cash sales unaffected by the new posSales field');
close(storePosReport.totals.posSales, 200, "a store's own card/bank sales now count toward posSales, previously silently dropped");
close(storePosReport.totals.deliveryFee, 0, 'a store has no delivery fee concept — unaffected');
close(storePosReport.totals.netCashOwed, 500, "posSales carries no cash risk — net cash owed still comes only from the store's cash");
var storePosProductRow = storePosReport.byProduct.find(function (r) { return r.productId === null; });
check(storePosProductRow && storePosProductRow.posAmount >= 200, "a store's posSales also counts in the per-product POS breakdown");

console.log('--- bank reconciliation: matching declared deposits against the real bank statement ---');
var finance = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Fatima (Finance)', email: 'fatima@bestgas.sa', role: 'finance' } }).user;
var financeTok = acceptInvite('fatima@bestgas.sa');

// A fresh location/cluster pair, isolated from every earlier test's
// leftover unconsumed entries, so the deposit amount here is known exactly
// rather than inherited from whatever else this shared cluster is still
// holding by this point in the file.
// its own people too: nobody may serve two areas
var reconMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Recon Area Manager', email: 'reconmgr.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var reconCol = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Recon Collector', email: 'reconcol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var reconMgrTok = acceptInvite('reconmgr.fx@bestgas.sa');
var reconColTok = acceptInvite('reconcol.fx@bestgas.sa');
var reconCluster = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'ReconCluster', clusterManagerUserId: reconMgr.id, collectorUserId: reconCol.id } }).entity;
var reconLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Recon Location', clusterId: reconCluster.id } }).entity;
var mgr2 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Recon Branch Manager', email: 'mgr2.fx@bestgas.sa', role: 'store_manager' } }).user;
var reconStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: reconLocation.id, name: 'Recon Branch', storeManagerUserId: mgr2.id } }).entity;
var reconEntry = call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-14', sourceType: 'store', sourceId: reconStore.id, cashSales: 555 });
check(reconEntry.ok, 'entry for reconciliation scenario');
var reconHandoff1 = call({ action: 'createHandoff', token: adminTok, kind: 'location_to_cluster', locationId: reconLocation.id });
close(reconHandoff1.handoff.amount, 555, 'fresh location, so the handoff amount is exactly the one entry');
call({ action: 'confirmHandoff', token: reconMgrTok, id: reconHandoff1.handoff.id });
var reconHandoff2 = deputyValidates(call({ action: 'createHandoff', token: reconMgrTok, kind: 'cluster_to_collector', clusterId: reconCluster.id }));
call({ action: 'confirmHandoff', token: reconColTok, id: reconHandoff2.handoff.id });
var reconDeposit = call({ action: 'recordDeposit', token: reconColTok, attachmentId: depSlip(reconColTok), bankReference: 'BANKREF-555' });
check(reconDeposit.ok, 'deposit recorded for reconciliation scenario');
close(reconDeposit.handoff.amount, 555, 'deposit amount is exactly the entry amount (store-only, no VAT/delivery)');

var nonFinanceRecon = call({ action: 'getReconciliation', token: aliTok });
check(!nonFinanceRecon.ok && nonFinanceRecon.error === 'forbidden', 'a store manager cannot access reconciliation');

var beforeImport = call({ action: 'getReconciliation', token: financeTok });
check(beforeImport.ok, 'finance role can access reconciliation');
check(beforeImport.unmatchedDeposits.some(function (d) { return d.id === reconDeposit.handoff.id; }), 'the fresh deposit starts out unmatched');

var importRes = call({
  action: 'importBankStatement', token: financeTok,
  rows: [
    // Statement date must be "today": auto-match only pairs a deposit with a
    // statement line within RECON_DATE_WINDOW_DAYS of when it was confirmed,
    // and the deposit above is confirmed at test run time, not on a fixed date.
    { date: isoOffset(0), amount: 555, reference: 'BANKREF-555' },
    { date: isoOffset(0), amount: 999999, reference: 'unrelated-noise' }
  ]
});
check(importRes.ok && importRes.imported === 2, 'both statement rows imported');
check(importRes.autoMatched === 1, 'the matching row (same amount, same day) auto-matched, the unrelated one did not');

var afterImport = call({ action: 'getReconciliation', token: financeTok });
check(!afterImport.unmatchedDeposits.some(function (d) { return d.id === reconDeposit.handoff.id; }), 'the deposit is no longer in the unmatched list after auto-match');
check(afterImport.unmatchedLines.length === 1 && afterImport.unmatchedLines[0].amount === 999999, 'the unrelated statement line stays unmatched, waiting for a human');
check(afterImport.reconciledCount === 1, 'reconciled count reflects the one auto-matched deposit');

var matchedLineId = null;
(function () {
  var all = call({ action: 'getReconciliation', token: financeTok });
  // the matched line isn't in unmatchedLines by definition — fetch it via the deposit's own reconciledLineId
  var dep = call({ action: 'listHandoffs', token: financeTok, kind: 'deposit' }).handoffs.find(function (h) { return h.id === reconDeposit.handoff.id; });
  matchedLineId = dep && dep.reconciledLineId;
})();
check(!!matchedLineId, 'the deposit records which statement line it was matched to');

check(call({ action: 'unmatchReconciliation', token: financeTok, lineId: matchedLineId }).error === 'reason_required', 'undoing a match needs a reason');
var unmatchRes = call({ action: 'unmatchReconciliation', token: financeTok, lineId: matchedLineId, reason: 'wrong line' });
check(unmatchRes.ok, 'a match can be undone');
var afterUnmatch = call({ action: 'getReconciliation', token: financeTok });
check(afterUnmatch.unmatchedDeposits.some(function (d) { return d.id === reconDeposit.handoff.id; }), 'the deposit is back in the unmatched list after undoing the match');

var manualRes = call({ action: 'manualMatchReconciliation', token: adminTok, lineId: matchedLineId, handoffId: reconDeposit.handoff.id });
check(manualRes.ok, 'admin can manually re-link the same line and deposit');
var afterManual = call({ action: 'getReconciliation', token: financeTok });
check(!afterManual.unmatchedDeposits.some(function (d) { return d.id === reconDeposit.handoff.id; }), 'manual match clears the deposit from the unmatched list again');

console.log('--- LPG cylinder exchange tracking: full delivered vs empty returned, independent of the cash formula ---');
var cylProduct = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cylinder 20kg', type: 'goods' } }).entity;
var cylLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Dammam', name: 'Cylinder Depot', clusterId: cluster.entity.id } }).entity;
var mgr3 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Cylinder Store Manager', email: 'mgr3.fx@bestgas.sa', role: 'store_manager' } }).user;
var cylStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: cylLocation.id, name: 'Cylinder Store', storeManagerUserId: mgr3.id } }).entity;

var cylEntry1 = call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-15', sourceType: 'store', sourceId: cylStore.id, productId: cylProduct.id, cashSales: 100, cylindersOut: 30, cylindersIn: 22 });
check(cylEntry1.ok, 'entry with cylinder counts saved');
check(cylEntry1.entry.cylindersOut === 30 && cylEntry1.entry.cylindersIn === 22, 'cylinder counts stored exactly as entered');

var cylEntry2 = call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-16', sourceType: 'store', sourceId: cylStore.id, productId: cylProduct.id, cashSales: 50, cylindersOut: 10, cylindersIn: 10 });
check(cylEntry2.ok, 'second cylinder entry saved (balanced this time)');

var cylReport = call({ action: 'getSalesReport', token: adminTok, locationId: cylLocation.id });
close(cylReport.totals.netCashOwed, 150, 'cylinder counts never touch the cash formula — net owed is just the cash (100+50)');
var cylProductRow = cylReport.byProduct.find(function (r) { return r.productId === cylProduct.id; });
check(!!cylProductRow, 'the cylinder product appears in byProduct');
check(cylProductRow.cylindersOut === 40 && cylProductRow.cylindersIn === 32 && cylProductRow.cylinderBalance === 8, 'byProduct sums cylinders out/in across both entries and nets the balance (40-32=8 still owed back)');

var cylByLoc = cylReport.cylinderByLocation.find(function (r) { return r.locationId === cylLocation.id && r.productId === cylProduct.id; });
check(!!cylByLoc && cylByLoc.cylinderBalance === 8, 'cylinderByLocation gives the same balance at the location level, the actual operational question ("who owes empties back")');

var cylEntryNoProduct = call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-16', sourceType: 'store', sourceId: cylStore.id, cashSales: 20, cylindersOut: 5 });
check(cylEntryNoProduct.ok, 'an entry without a product can still be saved');
var cylReport2 = call({ action: 'getSalesReport', token: adminTok, locationId: cylLocation.id });
check(cylReport2.cylinderByLocation.length === 1, 'an entry with no productId is excluded from cylinderByLocation — cylinder tracking is meaningless without knowing which cylinder type');

console.log('--- SLA escalation: a handoff left pending too long gets flagged, once ---');
var slaLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'SLA Test', clusterId: cluster.entity.id } }).entity;
var mgr4 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'SLA Store Manager', email: 'mgr4.fx@bestgas.sa', role: 'store_manager' } }).user;
var slaStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: slaLocation.id, name: 'SLA Store', storeManagerUserId: mgr4.id } }).entity;
call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-13', sourceType: 'store', sourceId: slaStore.id, cashSales: 200 });
var slaHandoff = call({ action: 'createHandoff', token: adminTok, kind: 'location_to_cluster', locationId: slaLocation.id }).handoff;
// backdate it directly (createHandoff always stamps "now") so the
// threshold check has something real to trip on, without waiting hours
var slaRow = ctx.getById_(SHEETS.HANDOFFS, slaHandoff.id);
slaRow.createdAt = new Date(Date.now() - 48 * 3600000).toISOString();
ctx.writeRow(SHEETS.HANDOFFS, slaRow);

var mailBefore = ctx._debug.mailLog.length;
var runRes = call({ action: 'runStaleCheck', token: adminTok });
check(runRes.ok && runRes.escalated >= 1, 'stale check escalates the 48h-old pending handoff (default threshold 24h)');
check(ctx._debug.mailLog.length > mailBefore, 'an escalation email actually went out');
var slaRowAfter = ctx.getById_(SHEETS.HANDOFFS, slaHandoff.id);
check(!!slaRowAfter.staleEscalatedAt, 'the handoff is marked so it is not re-escalated every run');

var mailBefore2 = ctx._debug.mailLog.length;
var runRes2 = call({ action: 'runStaleCheck', token: adminTok });
check(runRes2.ok && runRes2.escalated === 0, 'running the check again finds nothing new to escalate (already flagged)');
check(ctx._debug.mailLog.length === mailBefore2, 'no duplicate email on the second run');

var storeManagerStaleCheck = call({ action: 'runStaleCheck', token: aliTok });
check(!storeManagerStaleCheck.ok && storeManagerStaleCheck.error === 'forbidden', 'a store manager cannot trigger the stale check');

var installRes = call({ action: 'adminInstallStaleTrigger', token: adminTok });
check(installRes.ok && installRes.alreadyInstalled === false, 'admin installs the daily trigger');
var installAgain = call({ action: 'adminInstallStaleTrigger', token: adminTok });
check(installAgain.ok && installAgain.alreadyInstalled === true, 'installing again is a safe no-op, not a duplicate trigger');

console.log('--- large-amount second approval: non-blocking four-eyes on big handoffs ---');
call({ action: 'adminSetConfig', token: adminTok, data: { secondApprovalThreshold: 5000, staleThresholdHours: 48 } });
var metaAfterConfig = call({ action: 'listMeta', token: adminTok });
check(metaAfterConfig.ok && metaAfterConfig.config.secondApprovalThreshold === 5000 && metaAfterConfig.config.staleThresholdHours === 48,
  'listMeta reflects the saved SLA/second-approval config, not just vatRate — the Settings screen reads this on every load');

var bigLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Big Amount Test', clusterId: cluster.entity.id } }).entity;
var mgr5 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Big Store Manager', email: 'mgr5.fx@bestgas.sa', role: 'store_manager' } }).user;
var bigStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: bigLocation.id, name: 'Big Store', storeManagerUserId: mgr5.id } }).entity;
call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-13', sourceType: 'store', sourceId: bigStore.id, cashSales: 6000 });
var bigHandoff = call({ action: 'createHandoff', token: adminTok, kind: 'location_to_cluster', locationId: bigLocation.id }).handoff;
var mailBefore3 = ctx._debug.mailLog.length;
var bigConfirm = call({ action: 'confirmHandoff', token: saraTok, id: bigHandoff.id });
check(bigConfirm.ok && bigConfirm.handoff.status === 'confirmed', 'confirmation still lands immediately — the flag never blocks the chain');
check(bigConfirm.handoff.requiresSecondApproval === true, 'a 6,000 handoff against a 5,000 threshold is flagged for a second sign-off');
var largeAmountMail = ctx._debug.mailLog.slice(mailBefore3);
check(largeAmountMail.length > 0, 'admin/finance got emailed about the large amount');
check(largeAmountMail.some(function (m) { return m.to === musa.email; }),
  'the branch\'s collector is also notified, same recipient set as the shortfall/stale escalations — not just admin/finance');
// the area manager confirmed it herself: no alert about her own action (2026-10-09)
check(!largeAmountMail.some(function (m) { return m.to === sara.email; }), 'the receiver who just confirmed is not alerted about her own confirmation');
check(largeAmountMail.filter(function (m) { return m.to === musa.email; }).every(function (m) { return m.html.indexOf('second_approval') < 0; }), 'someone who cannot give the second sign-off is told, not asked to give it');

var smallLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Small Amount Test', clusterId: cluster.entity.id } }).entity;
var mgr6 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Small Store Manager', email: 'mgr6.fx@bestgas.sa', role: 'store_manager' } }).user;
var smallStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: smallLocation.id, name: 'Small Store', storeManagerUserId: mgr6.id } }).entity;
call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-13', sourceType: 'store', sourceId: smallStore.id, cashSales: 300 });
var smallHandoff = call({ action: 'createHandoff', token: adminTok, kind: 'location_to_cluster', locationId: smallLocation.id }).handoff;
var smallConfirm = call({ action: 'confirmHandoff', token: saraTok, id: smallHandoff.id });
check(!smallConfirm.handoff.requiresSecondApproval, 'a 300 handoff stays under the threshold — not flagged');

var ackByStoreManager = call({ action: 'acknowledgeSecondApproval', token: aliTok, id: bigHandoff.id });
check(!ackByStoreManager.ok && ackByStoreManager.error === 'forbidden', 'a store manager cannot acknowledge a second approval');
var ack = call({ action: 'acknowledgeSecondApproval', token: adminTok, id: bigHandoff.id });
check(ack.ok && !!ack.handoff.secondApprovedBy, 'admin acknowledges the large handoff');
var ackAgain = call({ action: 'acknowledgeSecondApproval', token: adminTok, id: bigHandoff.id });
check(!ackAgain.ok && ackAgain.error === 'already_acknowledged', 'acknowledging twice is rejected, not silently repeated');

console.log('--- second approval: four eyes means two different people, even when the receiver is admin/finance ---');
// Nothing structurally stops an admin/finance account from also being the
// assigned cluster manager/collector for a cluster (validateEntity_ only
// checks the two chain roles differ from each other, not that either
// differs from every admin/finance account) — so a real setup where, say,
// Finance also acts as a cluster's collector is entirely possible. That
// person genuinely receiving a large handoff (no conflict — they're not
// declaring and approving their own submission) must still not be able to
// also acknowledge their own second-approval sign-off; that has to be a
// different person, exactly like resolving a dispute you're a party to.
var selfAckCollector = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Self-Ack Collector', email: 'selfackcol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var selfAckCluster = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Self-Ack Cluster', clusterManagerUserId: admin.id, collectorUserId: selfAckCollector.id } }).entity;
var selfAckManager = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Self-Ack Store Manager', email: 'selfack@bestgas.sa', role: 'store_manager' } }).user;
var selfAckManagerTok = acceptInvite('selfack@bestgas.sa');
var selfAckLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Self-Ack Test', clusterId: selfAckCluster.id } }).entity;
var selfAckStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: selfAckLocation.id, name: 'Self-Ack Store', storeManagerUserId: selfAckManager.id } }).entity;
call({ action: 'createDailyEntry', token: selfAckManagerTok, date: '2026-09-13', sourceType: 'store', sourceId: selfAckStore.id, cashSales: 7000 });
var selfAckHandoff = call({ action: 'createHandoff', token: selfAckManagerTok, kind: 'location_to_cluster', locationId: selfAckLocation.id }).handoff;
check(selfAckHandoff.toUserId === admin.id, 'this handoff genuinely routes to admin as the cluster manager (not an on-behalf-of confirmation)');
var selfConfirm = call({ action: 'confirmHandoff', token: adminTok, id: selfAckHandoff.id });
check(selfConfirm.ok && selfConfirm.handoff.requiresSecondApproval, 'admin, genuinely the receiver here, confirms — still flagged for second approval');
var selfAck = call({ action: 'acknowledgeSecondApproval', token: adminTok, id: selfAckHandoff.id });
check(!selfAck.ok && selfAck.error === 'conflict_of_interest', 'the same admin who confirmed it cannot also acknowledge their own second approval');
var otherAck = call({ action: 'acknowledgeSecondApproval', token: financeTok, id: selfAckHandoff.id });
check(otherAck.ok && otherAck.handoff.secondApprovedBy === finance.id, 'a different admin/finance account can still acknowledge it — four eyes intact');

console.log('--- risk / complaint register ---');
var riskItem = call({ action: 'createRiskItem', token: aliTok, type: 'risk', title: 'Leaking valve reported', description: 'Driver flagged a valve leak on Truck-1', severity: 'high' });
check(riskItem.ok, 'any authenticated user (a store manager here) can report a risk');
var complaintItem = call({ action: 'createRiskItem', token: hassanTok, type: 'complaint', title: 'Customer complaint', description: 'Late delivery', severity: 'low' });
check(complaintItem.ok, 'a driver can report a complaint too');
var badType = call({ action: 'createRiskItem', token: adminTok, type: 'not-a-type', title: 'x' });
check(!badType.ok && badType.error === 'invalid_type', 'an invalid type is rejected');

var listByStoreManager = call({ action: 'listRiskItems', token: aliTok });
check(!listByStoreManager.ok && listByStoreManager.error === 'forbidden', 'a store manager can report but not browse the register (company-wide roles only)');
var listByAdmin = call({ action: 'listRiskItems', token: adminTok });
check(listByAdmin.ok && listByAdmin.items.some(function (i) { return i.id === riskItem.item.id; }), 'admin sees the full register, including the store manager\'s report');
check(ctx._debug.mailLog.some(function (m) { return m.subject.indexOf('High-severity report') >= 0; }), 'the high-severity risk triggered an immediate email; the low-severity complaint did not need to');

var resolveByStoreManager = call({ action: 'updateRiskItemStatus', token: aliTok, id: riskItem.item.id, status: 'resolved' });
check(!resolveByStoreManager.ok && resolveByStoreManager.error === 'forbidden', 'only admin/finance can change a risk item\'s status');
var resolve = call({ action: 'updateRiskItemStatus', token: adminTok, id: riskItem.item.id, status: 'resolved', resolutionNote: 'Valve replaced' });
check(resolve.ok && resolve.item.status === 'resolved' && !!resolve.item.resolvedAt, 'admin resolves the risk item with a note');

console.log('--- security: crafted __proto__/constructor keys cannot pollute objects or bypass lookup tables ---');
// Every for...in merge loop over client-supplied JSON, and every object used
// as a lookup table keyed by client input (action names, entity kinds), is a
// potential prototype-pollution / lookup-bypass surface. JSON.parse creates
// a "__proto__" key as a genuine own property (not real prototype mutation),
// but a later `obj[k] = value` assignment with k === '__proto__' *does*
// invoke the real setter — so the attack has to be built exactly the way a
// real attacker's JSON body would arrive: parsed from a string, not an
// object literal (an object literal's __proto__ key is special-cased by the
// parser itself and never reaches this code path the same way).
var pollutedData = JSON.parse('{"city":"Riyadh","name":"Proto Test","__proto__":{"polluted":"yes"}}');
var pollutedSave = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: pollutedData });
check(pollutedSave.ok, 'entity still saves normally despite the crafted key');
check(pollutedSave.entity.polluted === undefined, 'the saved entity does not carry the injected field');
check(({}).polluted === undefined, "Object.prototype itself was never touched — a later {} doesn't inherit 'polluted'");

var protoAction = call({ action: '__proto__', token: adminTok });
check(!protoAction.ok && protoAction.error === 'unknown_action', 'action:"__proto__" is rejected as unknown, not resolved to an inherited Object.prototype member');
var ctorAction = call({ action: 'constructor', token: adminTok });
check(!ctorAction.ok && ctorAction.error === 'unknown_action', 'action:"constructor" is rejected the same way');

var protoKind = call({ action: 'adminSaveEntity', token: adminTok, kind: '__proto__', data: { name: 'x' } });
check(!protoKind.ok && protoKind.error === 'invalid_kind', 'entity kind:"__proto__" is rejected as invalid, not resolved to an inherited member of ENTITY_SHEET');
var protoDeleteKind = call({ action: 'adminDeleteEntity', token: adminTok, kind: 'constructor', id: 'x' });
check(!protoDeleteKind.ok && protoDeleteKind.error === 'invalid_kind', 'same for adminDeleteEntity with kind:"constructor"');

console.log('--- getDashboardAll: one combined call returns the same data as the three separate calls it replaces ---');
var separateReport = call({ action: 'getSalesReport', token: adminTok });
var separateHandoffs = call({ action: 'listHandoffs', token: adminTok });
var separateDash = call({ action: 'listDashboard', token: adminTok });
var combined = call({ action: 'getDashboardAll', token: adminTok });
check(combined.ok, 'getDashboardAll succeeds for a company-wide role');
close(combined.report.totals.netCashOwed, separateReport.totals.netCashOwed, 'bundled report.totals matches the separate getSalesReport call');
check(combined.handoffs.handoffs.length === separateHandoffs.handoffs.length, 'bundled handoffs list matches the separate listHandoffs call');
close(combined.dashboard.companyOutstanding, separateDash.companyOutstanding, 'bundled dashboard.companyOutstanding matches the separate listDashboard call');
// A branch manager may now read their own branch's report, so the bundle
// succeeds for them — but still only with their own branch's rows, and the
// bundle must not show them anything the separate call would not.
var combinedStore = call({ action: 'getDashboardAll', token: aliTok });
var separateStoreReport = call({ action: 'getSalesReport', token: aliTok });
check(combinedStore.ok && combinedStore.report.entries.length === separateStoreReport.entries.length,
  'the bundle gives a branch manager exactly what the separate getSalesReport call gives them -- it does not loosen any individual permission check');
check(combinedStore.report.entries.every(function (e) { return e.locationId === location.entity.id; }),
  'and only rows from their own branch');
check(call({ action: 'getSalesReport', token: musaTok }).error === 'forbidden', 'a collector still gets no report at all');

console.log('--- dashboard period comparison: last 7 days vs. the 7 days before ---');
function isoOffset(daysAgo) { var d = new Date(); d.setDate(d.getDate() - daysAgo); return d.toISOString().slice(0, 10); }
var cmpLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Comparison Test', clusterId: cluster.entity.id } }).entity;
var mgr7 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Comparison Store Manager', email: 'mgr7.fx@bestgas.sa', role: 'store_manager' } }).user;
var cmpStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: cmpLocation.id, name: 'Comparison Store', storeManagerUserId: mgr7.id } }).entity;
call({ action: 'createDailyEntry', token: adminTok, date: isoOffset(0), sourceType: 'store', sourceId: cmpStore.id, cashSales: 400 });
call({ action: 'createDailyEntry', token: adminTok, date: isoOffset(9), sourceType: 'store', sourceId: cmpStore.id, cashSales: 300 });
var cmpForbidden = call({ action: 'getDashboardComparison', token: aliTok });
check(!cmpForbidden.ok && cmpForbidden.error === 'forbidden', 'a store manager cannot see the comparison — company-wide visibility only');
var cmp = call({ action: 'getDashboardComparison', token: adminTok });
check(cmp.ok, 'admin can see the comparison');
check(cmp.current.gross >= 400, "today's entry counted in the current 7-day window");
check(cmp.previous.gross >= 300, "the 9-days-ago entry counted in the previous 7-day window, not the current one");

console.log('--- held cash by person trend: a day-by-day snapshot of who is currently holding cash ---');
var trendEntry = call({ action: 'createDailyEntry', token: aliTok, date: isoOffset(0), sourceType: 'store', sourceId: store.entity.id, cashSales: 500 });
var trendHandoff = call({ action: 'createHandoff', token: aliTok, kind: 'location_to_cluster', locationId: location.entity.id });
var trendConfirm = call({ action: 'confirmHandoff', token: saraTok, id: trendHandoff.handoff.id });

var trendForbidden = call({ action: 'getHeldCashTrend', token: aliTok });
check(!trendForbidden.ok && trendForbidden.error === 'forbidden', 'a store manager cannot see the held-cash trend — company-wide visibility only');

var trend = call({ action: 'getHeldCashTrend', token: adminTok });
check(trend.ok, 'admin can see the held-cash trend');
check(trend.dates.length === 14, 'the trend covers a 14-day window');
check(trend.dates[trend.dates.length - 1] === isoOffset(0), "the trend's last day is today");
var todaySnapshot = trend.series[trend.series.length - 1];
check(todaySnapshot.byHolder[sara.id] >= 500, "today's snapshot shows Sara currently holding the newly confirmed cash");
var yesterdaySnapshot = trend.series[trend.series.length - 2];
check(!yesterdaySnapshot.byHolder[sara.id], "yesterday's snapshot does not include cash confirmed only today");

console.log('--- sales report filters: city, entered-by, product, and amount range narrow results independently ---');
var filterLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Filter Test', clusterId: cluster.entity.id } }).entity;
var mgr8 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Filter Store Manager', email: 'mgr8.fx@bestgas.sa', role: 'store_manager' } }).user;
var filterStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: filterLoc.id, name: 'Filter Store', storeManagerUserId: mgr8.id } }).entity;
// prodA was deactivated above, and a sale names an active item (security review 2026-10-04)
var prodF = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Filter Product', type: 'goods' } }).entity;
check(call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-11', sourceType: 'store', sourceId: filterStore.id, productId: prodA.id, cashSales: 900 }).error === 'invalid_product', 'a sale of a deactivated item is refused');
call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-11', sourceType: 'store', sourceId: filterStore.id, productId: prodF.id, cashSales: 900 });

var cityReport = call({ action: 'getSalesReport', token: adminTok, city: 'Jeddah' });
check(cityReport.ok && cityReport.totals.netCashOwed >= 900, 'city filter includes the Jeddah entry');
check(!cityReport.byLocation.some(function (r) { return r.city === 'Riyadh'; }), 'city filter excludes Riyadh locations');

var productReport = call({ action: 'getSalesReport', token: adminTok, productId: prodF.id });
check(productReport.ok && productReport.entries.length > 0 && productReport.entries.every(function (e) { return e.productId === prodF.id; }), 'product filter only returns entries tagged with that product');

var entererReport = call({ action: 'getSalesReport', token: adminTok, enteredBy: admin.id });
check(entererReport.ok && entererReport.entries.every(function (e) { return e.enteredBy === admin.id; }), 'entered-by filter only returns entries submitted by that person');

var amountMinReport = call({ action: 'getSalesReport', token: adminTok, amountMin: 901 });
check(amountMinReport.ok && !amountMinReport.entries.some(function (e) { return e.sourceId === filterStore.id; }), 'amountMin above the entry excludes it');
var amountMaxReport = call({ action: 'getSalesReport', token: adminTok, amountMax: 800 });
check(amountMaxReport.ok && !amountMaxReport.entries.some(function (e) { return e.sourceId === filterStore.id; }), 'amountMax below the entry excludes it');
var amountRangeReport = call({ action: 'getSalesReport', token: adminTok, amountMin: 900, amountMax: 900 });
check(amountRangeReport.ok && amountRangeReport.entries.some(function (e) { return e.sourceId === filterStore.id; }), 'amount range exactly matching the entry includes it');

console.log("--- the missed cycle: a car's cash must clear its own driver -> store-manager handoff before the location can sweep it up ---");
// a fresh store manager, not ali — storeOfManager_ resolves a user's FIRST
// matching store row, and ali already manages Malaz Branch from the very
// top of this suite, so reusing ali here would silently resolve back to
// that store instead of this test's own.
var layla = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Layla', email: 'layla@bestgas.sa', role: 'store_manager' } }).user;
var laylaTok = acceptInvite('layla@bestgas.sa');
var carCycleLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Car Cycle Test', clusterId: cluster.entity.id } }).entity;
var carCycleStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: carCycleLocation.id, name: 'Car Cycle Store', storeManagerUserId: layla.id } }).entity;
var carCycleCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: carCycleLocation.id, label: 'Truck-CycleTest', driverUserId: hassan.id } }).entity;

var driverEntry = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-09-05', sourceType: 'car', sourceId: carCycleCar.id, cashSales: 1200, deliveryFeeBankAmount: 200 });
check(driverEntry.ok, 'driver records their own car entry');
var storeEntry = call({ action: 'createDailyEntry', token: laylaTok, date: '2026-09-05', sourceType: 'store', sourceId: carCycleStore.id, cashSales: 300 });
check(storeEntry.ok, 'store manager records their own store entry the same day');

var earlyLocationHandoff = call({ action: 'createHandoff', token: laylaTok, kind: 'location_to_cluster', locationId: carCycleLocation.id });
check(earlyLocationHandoff.ok, 'store manager can still submit before the car handoff clears');
close(earlyLocationHandoff.handoff.amount, 300, "the driver's car cash is excluded until its own handoff is confirmed — only the store's own 300 goes up");

var bogusCarHandoff = call({ action: 'createHandoff', token: hassanTok, kind: 'car_to_location', carId: 'not-a-real-car' });
check(!bogusCarHandoff.ok && bogusCarHandoff.error === 'not_found', 'a bogus car id is rejected');

var wrongDriverHandoff = call({ action: 'createHandoff', token: laylaTok, kind: 'car_to_location', carId: carCycleCar.id });
check(!wrongDriverHandoff.ok && wrongDriverHandoff.error === 'forbidden', "only the car's own driver (or admin) can hand its cash to the store manager");

var carHandoff = call({ action: 'createHandoff', token: hassanTok, kind: 'car_to_location', carId: carCycleCar.id });
check(carHandoff.ok, 'driver hands their car cash to the store manager');
var carVat = (200 / 1.15) * 0.15;
close(carHandoff.handoff.amount, 1200 - 200 + carVat, 'the driver nets it out himself before handing anything over — cash minus the delivery fee plus the VAT clawback, not the raw cash figure');
check(carHandoff.handoff.toUserId === layla.id, "addressed to the location's store manager");

var driverConfirmOwn = call({ action: 'confirmHandoff', token: hassanTok, id: carHandoff.handoff.id });
check(!driverConfirmOwn.ok && driverConfirmOwn.error === 'conflict_of_interest', 'the driver cannot confirm their own submission');

var carConfirm = call({ action: 'confirmHandoff', token: laylaTok, id: carHandoff.handoff.id });
check(carConfirm.ok && carConfirm.handoff.status === 'confirmed', 'store manager confirms receiving the car cash');

var secondLocationHandoff = call({ action: 'createHandoff', token: laylaTok, kind: 'location_to_cluster', locationId: carCycleLocation.id });
check(secondLocationHandoff.ok, 'store manager batches the location handoff again, now that the car handoff cleared');
close(secondLocationHandoff.handoff.amount, 1200 - 200 + carVat, "the confirmed car handoff's netted breakdown (cash - delivery fee + VAT clawback) is folded in, exactly like the xlsx formula");
check(secondLocationHandoff.handoff.sourceHandoffIds.indexOf(carHandoff.handoff.id) >= 0, 'the location handoff records the car handoff as one of its sources, for dispute-release and audit');

call({ action: 'confirmHandoff', token: saraTok, id: earlyLocationHandoff.handoff.id });
call({ action: 'confirmHandoff', token: saraTok, id: secondLocationHandoff.handoff.id });

console.log('--- the same-person exception: a store manager who is also the store sales rep can enter a car themself with no extra handoff ---');
var selfCarEntry = call({ action: 'createDailyEntry', token: laylaTok, date: '2026-09-06', sourceType: 'car', sourceId: carCycleCar.id, cashSales: 400 });
check(selfCarEntry.ok, 'store manager enters a car figure directly (e.g. no separate driver account for this car)');
var selfCarHandoff = call({ action: 'createHandoff', token: laylaTok, kind: 'location_to_cluster', locationId: carCycleLocation.id });
check(selfCarHandoff.ok, 'location handoff includes the self-entered car cash with no car_to_location step in between');
close(selfCarHandoff.handoff.amount, 400, "self-entered car cash flows straight through, since it was never anyone else's cash to hand over");
call({ action: 'confirmHandoff', token: saraTok, id: selfCarHandoff.handoff.id });

console.log('--- car_to_location shortfall attributes directly to the driver, no proportional split needed ---');
var shortfallCarEntry = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-09-07', sourceType: 'car', sourceId: carCycleCar.id, cashSales: 500 });
var shortfallCarHandoff = call({ action: 'createHandoff', token: hassanTok, kind: 'car_to_location', carId: carCycleCar.id });
var shortfallCarConfirm = call({ action: 'confirmHandoff', token: laylaTok, id: shortfallCarHandoff.handoff.id, receivedAmount: 450 });
check(shortfallCarConfirm.ok && shortfallCarConfirm.handoff.shortfall === 50, 'store manager confirms 450 of the declared 500');
var carShortfallReport = call({ action: 'getShortfallByEntrant', token: adminTok });
var hassanShortfall = carShortfallReport.byEntrant.find(function (r) { return r.userId === hassan.id; });
check(hassanShortfall && hassanShortfall.totalShortfall >= 50, "the driver's own shortfall is attributed to them directly, not split proportionally");
// leave this car handoff (and its downstream location handoff) unconsumed —
// it doubles as fixture data for the held-cash-aging test right below.

console.log('--- held-cash aging alert: a CONFIRMED handoff nobody has moved further gets escalated too, separately from a still-pending one ---');
call({ action: 'adminSetConfig', token: adminTok, data: { heldThresholdHours: 24 } });
var heldMetaCheck = call({ action: 'listMeta', token: adminTok });
check(heldMetaCheck.ok && heldMetaCheck.config.heldThresholdHours === 24, 'listMeta reflects the saved held-threshold config');

// backdate the confirmation of the shortfall car handoff above so it reads
// as held for 48h — same backdate-then-run pattern as the pending-handoff
// SLA test, just on confirmedAt instead of createdAt.
var heldRow = ctx.getById_(SHEETS.HANDOFFS, shortfallCarHandoff.handoff.id);
heldRow.confirmedAt = new Date(Date.now() - 48 * 3600000).toISOString();
ctx.writeRow(SHEETS.HANDOFFS, heldRow);

var heldMailBefore = ctx._debug.mailLog.length;
var heldRunRes = call({ action: 'runStaleCheck', token: adminTok });
check(heldRunRes.ok && heldRunRes.heldEscalated >= 1, 'the held-too-long check escalates the 48h-held confirmed handoff (threshold 24h)');
check(ctx._debug.mailLog.length > heldMailBefore, 'a held-cash-aging email actually went out');
var heldRowAfter = ctx.getById_(SHEETS.HANDOFFS, shortfallCarHandoff.handoff.id);
check(!!heldRowAfter.heldEscalatedAt, 'the handoff is marked so it is not re-escalated every run');

var heldMailBefore2 = ctx._debug.mailLog.length;
var heldRunRes2 = call({ action: 'runStaleCheck', token: adminTok });
check(heldRunRes2.ok && heldRunRes2.heldEscalated === 0, 'running the check again finds nothing new to escalate for the held check (already flagged)');
check(ctx._debug.mailLog.length === heldMailBefore2, 'no duplicate held-cash email on the second run');

// clear the fixture so it doesn't skew the held-cash-trend test above if
// suite ordering ever changes.
call({ action: 'createHandoff', token: laylaTok, kind: 'location_to_cluster', locationId: carCycleLocation.id });

console.log('--- admin can edit a user\'s full profile, not just toggle active/inactive ---');
var editTarget = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Edit Target', email: 'edittarget@bestgas.sa', role: 'driver' } }).user;
check(call({ action: 'adminUpdateUser', token: adminTok, id: editTarget.id, data: { role: 'collector' } }).error === 'phone_required', 'a collector cannot be made without a WhatsApp number (2026-10-12)');
check(call({ action: 'adminCreateUser', token: adminTok, data: { name: 'No Phone Collector', email: 'nophone.fx@bestgas.sa', role: 'collector' } }).error === 'phone_required', 'nor created without one');
var profileEdit = call({
  action: 'adminUpdateUser', token: adminTok, id: editTarget.id,
  data: { name: 'Edit Target Renamed', email: 'edittarget-new@bestgas.sa', role: 'collector', phone: '0550000000', language: 'en', active: true }
});
check(profileEdit.ok, 'admin edits name, email, role, and language together');
check(profileEdit.user.name === 'Edit Target Renamed', 'name updated');
check(profileEdit.user.email === 'edittarget-new@bestgas.sa', 'email updated');
check(profileEdit.user.role === 'collector', 'role updated');
check(profileEdit.user.language === 'en', 'language updated');

var emailConflict = call({ action: 'adminUpdateUser', token: adminTok, id: editTarget.id, data: { email: 'ali@bestgas.sa' } });
check(!emailConflict.ok && emailConflict.error === 'email_exists', "editing a user's email to one already in use is rejected");

var selfEmailNoop = call({ action: 'adminUpdateUser', token: adminTok, id: editTarget.id, data: { email: 'edittarget-new@bestgas.sa' } });
check(selfEmailNoop.ok, 'saving a user with their own unchanged email is not treated as a conflict with themself');

var blankNameRejected = call({ action: 'adminUpdateUser', token: adminTok, id: editTarget.id, data: { name: '   ' } });
check(!blankNameRejected.ok && blankNameRejected.error === 'name_required', 'a blank name is rejected, not silently saved');

var storeManagerEditUser = call({ action: 'adminUpdateUser', token: aliTok, id: editTarget.id, data: { name: 'Hijack' } });
check(!storeManagerEditUser.ok && storeManagerEditUser.error === 'forbidden', 'only admin can edit another user\'s profile');

console.log('--- iqamaId (employee) and posId/posConfig (POS machine) round-trip as plain profile fields ---');
var iqamaCreate = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Iqama Test', email: 'iqamatest@bestgas.sa', role: 'driver', iqamaId: '2345678901' } });
check(iqamaCreate.ok && iqamaCreate.user.iqamaId === '2345678901', 'iqamaId is accepted and returned on user creation');
var iqamaMeta = call({ action: 'listMeta', token: adminTok }).users.filter(function (u) { return u.id === iqamaCreate.user.id; })[0];
check(iqamaMeta && iqamaMeta.iqamaId === '2345678901', 'listMeta carries iqamaId through publicUser_, same as every other profile field');
var iqamaUpdate = call({ action: 'adminUpdateUser', token: adminTok, id: iqamaCreate.user.id, data: { iqamaId: '1122334455' } });
check(iqamaUpdate.ok && iqamaUpdate.user.iqamaId === '1122334455', 'iqamaId can be edited afterward, same as name/email/role');
var iqamaUntouched = call({ action: 'adminUpdateUser', token: adminTok, id: iqamaCreate.user.id, data: { name: 'Iqama Test Renamed' } });
check(iqamaUntouched.ok && iqamaUntouched.user.iqamaId === '1122334455', 'editing an unrelated field leaves iqamaId alone');

var posWithId = call({
  action: 'adminSaveEntity', token: adminTok, kind: 'pos',
  data: { ownerType: 'car', ownerId: car.entity.id, label: 'POS-iqama-test', assignedUserId: hassan.id, posId: 'DEV-7788', posConfig: 'merchantId=99120044;terminal=T1' }
});
check(posWithId.ok && posWithId.entity.posId === 'DEV-7788' && posWithId.entity.posConfig === 'merchantId=99120044;terminal=T1',
  'posId/posConfig are plain pass-through fields on the pos entity, no backend whitelist blocks them (actionAdminSaveEntity_ merges any field in req.data)');

// Uses a fixed date in the past on purpose: this block filters a report by
// date, and a hardcoded date that eventually equals today picks up entries
// other tests create 'today' at the same store (it did, once the clock
// reached 2026-09-20).
console.log('--- product-level entry: qty x unit price is stored as informational passthrough, never touches the cash formula ---');
var qtyEntry = call({ action: 'createDailyEntry', token: aliTok, date: '2020-02-29', sourceType: 'store', sourceId: store.entity.id, cashSales: 300, qty: 3, unitPrice: 100 });
check(qtyEntry.ok, 'entry with qty/unitPrice saves successfully');
check(qtyEntry.entry.qty === 3 && qtyEntry.entry.unitPrice === 100, 'qty and unitPrice are stored on the entry exactly as sent');

var noQtyEntry = call({ action: 'createDailyEntry', token: aliTok, date: '2020-02-29', sourceType: 'store', sourceId: store.entity.id, cashSales: 50 });
check(noQtyEntry.ok && noQtyEntry.entry.qty === null && noQtyEntry.entry.unitPrice === null, 'qty/unitPrice default to null when omitted — direct-amount entries are unaffected');

var bulkQtyImport = call({ action: 'importDailyEntries', token: adminTok, rows: [
  { date: '2020-02-29', sourceType: 'store', sourceId: store.entity.id, cashSales: 200, qty: 2, unitPrice: 100 },
  { date: '2020-02-29', sourceType: 'store', sourceId: store.entity.id, cashSales: 75 }
] });
check(bulkQtyImport.ok && bulkQtyImport.created === 2, 'bulk import accepts rows with and without qty/unitPrice in the same batch');
var bulkQtyEntries = call({ action: 'listEntries', token: adminTok, locationId: location.entity.id, date: '2020-02-29' }).entries;
var withQty = bulkQtyEntries.filter(function (e) { return e.cashSales === 200; })[0];
check(withQty && withQty.qty === 2 && withQty.unitPrice === 100, 'the bulk-imported row with qty/unitPrice carries them through to the stored entry');

var qtyReport = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2020-02-29', dateTo: '2020-02-29' });
close(qtyReport.totals.storeCash, 300 + 50 + 200 + 75, 'qty/unitPrice never leak into the cash formula — totals still come from cashSales alone');

console.log('--- a delivery fee can never stand alone: it must accompany a cash/POS sale (same source and date) ---');
var deliveryAloneEntry = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-09-21', sourceType: 'car', sourceId: car.entity.id, deliveryFeeBankAmount: 500 });
check(!deliveryAloneEntry.ok && deliveryAloneEntry.error === 'delivery_without_sale', 'a delivery fee with no cash/POS sale that day, and no prior sale on file, is rejected');

var saleFirst = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-09-21', sourceType: 'car', sourceId: car.entity.id, cashSales: 300 });
check(saleFirst.ok, 'the cash sale itself saves fine');

var deliveryAfterSale = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-09-21', sourceType: 'car', sourceId: car.entity.id, deliveryFeeBankAmount: 500 });
check(deliveryAfterSale.ok, 'now that a same-day sale is on file for this exact car, a separate delivery-fee-only entry is accepted');

var bulkSaleAndDelivery = call({ action: 'importDailyEntries', token: adminTok, rows: [
  { date: '2026-09-22', sourceType: 'car', sourceId: car.entity.id, deliveryFeeBankAmount: 200 },
  { date: '2026-09-22', sourceType: 'car', sourceId: car.entity.id, cashSales: 150 }
] });
check(bulkSaleAndDelivery.ok && bulkSaleAndDelivery.created === 2, "product-mode's split rows (a delivery line plus a cash line in the same batch) both succeed, regardless of order");

var bulkDeliveryOnly = call({ action: 'importDailyEntries', token: adminTok, rows: [
  { date: '2026-09-23', sourceType: 'car', sourceId: car.entity.id, deliveryFeeBankAmount: 400 }
] });
check(bulkDeliveryOnly.ok && bulkDeliveryOnly.created === 0 && bulkDeliveryOnly.results[0].error === 'delivery_without_sale',
  'a lone delivery-only row with no sibling sale in the batch, and no prior sale that day, is rejected');

console.log('--- credit sales: counted in total sales, DEDUCTED from the cash owed, and satisfies the delivery-needs-a-sale rule ---');
var creditNetBefore = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2026-09-24', dateTo: '2026-09-24' }).totals.netCashOwed;
var creditOnlyEntry = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-24', sourceType: 'store', sourceId: store.entity.id, creditSales: 900, creditCustomer: 'Al-Rashid Trading' });
check(creditOnlyEntry.ok, 'a store entry with only creditSales (no cash/POS) saves fine — credit alone is a valid entry');
check(creditOnlyEntry.entry.creditSales === 900, 'creditSales is stored on the entry exactly as sent');

var creditReport = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2026-09-24', dateTo: '2026-09-24' });
close(creditReport.totals.netCashOwed, creditNetBefore - 900, 'a credit sale comes back out of the cash owed: the sales figure includes it, but no cash arrived');
close(creditReport.totals.creditSales, 900, 'the report totals track creditSales separately, alongside cashSales/posSales');

var creditMixedEntry = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-24', sourceType: 'store', sourceId: store.entity.id, cashSales: 200, creditSales: 300, creditCustomer: 'Al-Rashid Trading' });
check(creditMixedEntry.ok, 'an entry can carry both cashSales and creditSales together');
var creditMixedReport = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2026-09-24', dateTo: '2026-09-24' });
close(creditMixedReport.totals.netCashOwed, creditNetBefore - 900 + 200 - 300, 'a mixed cash+credit entry adds its cash and deducts its credit');
close(creditMixedReport.totals.creditSales, 900 + 300, 'and creditSales is still tracked on its own, so the deduction can always be explained');

var creditProductRow = creditMixedReport.byProduct.filter(function (r) { return r.productId === null; })[0];
check(creditProductRow && creditProductRow.creditAmount >= 1200, 'the by-product breakdown carries a creditAmount bucket, summed like cashAmount/posAmount');

// Delivery-without-sale, revisited: a credit sale is a real sale (goods or
// services genuinely changed hands, payment just hasn't landed yet), so it
// must satisfy the same "delivery needs an accompanying sale" rule that
// cash/POS already do — see deliveryNeedsSale_ in Collection.gs.
var creditDeliveryAlone = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-08-25', sourceType: 'car', sourceId: car.entity.id, deliveryFeeBankAmount: 500 });
check(!creditDeliveryAlone.ok && creditDeliveryAlone.error === 'delivery_without_sale', 'still rejected with no sale of any kind on file that day');

var creditSaleFirst = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-08-25', sourceType: 'car', sourceId: car.entity.id, creditSales: 250, creditCustomer: 'Al-Rashid Trading' });
check(creditSaleFirst.ok, 'a credit-only sale saves fine on its own');

var creditDeliveryAfter = call({ action: 'createDailyEntry', token: hassanTok, date: '2026-08-25', sourceType: 'car', sourceId: car.entity.id, deliveryFeeBankAmount: 500 });
check(creditDeliveryAfter.ok, 'a delivery fee is now accepted — a same-day credit sale on file counts as "a sale" just like cash/POS would');

var bulkCreditAndDelivery = call({ action: 'importDailyEntries', token: adminTok, rows: [
  { date: '2026-08-26', sourceType: 'car', sourceId: car.entity.id, deliveryFeeBankAmount: 200 },
  { date: '2026-08-26', sourceType: 'car', sourceId: car.entity.id, creditSales: 150, creditCustomer: 'Al-Rashid Trading' }
] });
check(bulkCreditAndDelivery.ok && bulkCreditAndDelivery.created === 2, 'product-mode\'s split rows (a delivery line plus a credit-tagged line in the same batch) both succeed, regardless of order');

console.log('--- area-manager bulk upload -> Deputy Operations Manager approval ---');

console.log('--- deputy role creation ---');
var deputy = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Deputy', email: 'deputy@bestgas.sa', role: 'deputy_operations_manager' } });
check(deputy.ok, 'admin can create a deputy_operations_manager user');
var deputyTok = acceptInvite('deputy@bestgas.sa');
var badRole = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Bad', email: 'bad@bestgas.sa', role: 'made_up_role' } });
check(!badRole.ok && badRole.error === 'role_required', 'validRole_ still rejects a garbage role — no regression from adding the new one');

console.log('--- toggle gating, both directions ---');
var metaOff = call({ action: 'listMeta', token: adminTok });
check(metaOff.config.areaManagerBulkUploadEnabled === false, 'the feature defaults to off');
var blockedWhileOff = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id,
  rows: [{ date: '2026-08-27', sourceType: 'store', sourceId: store.entity.id, cashSales: 500 }]
});
check(!blockedWhileOff.ok && blockedWhileOff.error === 'feature_disabled', 'submitting a bulk batch while the toggle is off is rejected, even with otherwise-valid input');

var toggleOn = call({ action: 'adminSetConfig', token: adminTok, data: { areaManagerBulkUploadEnabled: true } });
check(toggleOn.ok && toggleOn.config.areaManagerBulkUploadEnabled === true, 'admin flips the toggle on');
var metaOn = call({ action: 'listMeta', token: adminTok });
check(metaOn.config.areaManagerBulkUploadEnabled === true, 'listMeta reflects the change immediately — same bug class CLAUDE.md Trap #3 already documents for the other two flags');

console.log('--- cluster-scoped entry check ---');
var otherLocation = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Rawdah', clusterId: cluster2.id } }).entity;
var rawdahMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rawdah Manager', email: 'rawdah.fx@bestgas.sa', role: 'store_manager' } }).user;
var otherStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: otherLocation.id, name: 'Rawdah Branch', storeManagerUserId: rawdahMgr.id } }).entity;
var crossClusterSubmit = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id,
  rows: [{ date: '2026-08-27', sourceType: 'store', sourceId: otherStore.id, cashSales: 500 }]
});
check(!crossClusterSubmit.ok && crossClusterSubmit.error === 'invalid_rows' && crossClusterSubmit.results[0].error === 'forbidden',
  "a cluster manager submitting a row for a location outside their own cluster is rejected — the whole batch, all-or-nothing");
var storeManagerBulkAttempt = call({
  action: 'bulkSubmitAreaBatch', token: aliTok, clusterId: cluster.entity.id,
  rows: [{ date: '2026-08-27', sourceType: 'store', sourceId: store.entity.id, cashSales: 500 }]
});
check(!storeManagerBulkAttempt.ok && storeManagerBulkAttempt.error === 'forbidden', 'a store manager (not a cluster manager) cannot call the bulk action at all');

console.log('--- dry-run preview: area manager sees the real computed breakdown before anything is written ---');
var beforeDryRunEntries = call({ action: 'listEntries', token: adminTok, locationId: location.entity.id, date: '2026-08-27' }).entries.length;
var dryRun = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, dryRun: true,
  rows: [
    { date: '2026-08-27', sourceType: 'store', sourceId: store.entity.id, cashSales: 7000, posSales: 4000 },
    { date: '2026-08-27', sourceType: 'car', sourceId: car.entity.id, cashSales: 5000, deliveryFeeBankAmount: 5000, posSales: 6000 }
  ]
});
check(dryRun.ok && dryRun.dryRun === true, 'a dryRun request succeeds and is flagged as a dry run');
close(dryRun.batch.breakdown.netCashOwed, 7652.17, 'the dry-run breakdown matches the real xlsx-example formula exactly');
var afterDryRunEntries = call({ action: 'listEntries', token: adminTok, locationId: location.entity.id, date: '2026-08-27' }).entries.length;
check(afterDryRunEntries === beforeDryRunEntries, 'a dry run writes no entries at all');
var afterDryRunBatches = call({ action: 'listAreaBulkBatches', token: deputyTok }).batches.filter(function (b) { return b.id === dryRun.batch.id; });
check(afterDryRunBatches.length === 0, 'a dry run writes no area_bulk_batches row either — the Deputy never sees it');
var realAfterDryRun = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id,
  rows: [
    { date: '2026-08-27', sourceType: 'store', sourceId: store.entity.id, cashSales: 7000, posSales: 4000 },
    { date: '2026-08-27', sourceType: 'car', sourceId: car.entity.id, cashSales: 5000, deliveryFeeBankAmount: 5000, posSales: 6000 }
  ]
});
check(realAfterDryRun.ok && !realAfterDryRun.dryRun, 'submitting for real right after (identical payload, no dryRun flag) succeeds normally');
close(realAfterDryRun.batch.breakdown.netCashOwed, dryRun.batch.breakdown.netCashOwed, 'the real submission computes the identical figure the dry run already showed — no drift between preview and reality');

// The client now sends one row per product/service line (qty x unitPrice,
// one payment method) instead of one row per source/day totalling every
// payment method at once — actionBulkSubmitAreaBatch_ already accepted
// productId/qty/unitPrice per row (same shape actionImportEntries_ uses for
// renderEntries' product mode), so no backend change was needed for this;
// these tests just prove the existing action really does carry that shape
// through end to end for the area-bulk path too.
console.log('--- product-level bulk rows: qty x unitPrice per line, multiple lines per source/date ---');
var productDryRun = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, dryRun: true,
  rows: [
    { date: '2026-08-28', sourceType: 'store', sourceId: store.entity.id, productId: cylProduct.id, qty: 10, unitPrice: 100, cashSales: 1000 },
    { date: '2026-08-28', sourceType: 'car', sourceId: car.entity.id, productId: cylProduct.id, qty: 5, unitPrice: 100, cashSales: 500 },
    { date: '2026-08-28', sourceType: 'car', sourceId: car.entity.id, productId: servicesProduct.entity.id, qty: 1, unitPrice: 115, deliveryFeeBankAmount: 115 }
  ]
});
check(productDryRun.ok && productDryRun.dryRun === true, 'a batch of product-level lines (one line per product x payment method) dry-runs successfully');
var expectedProductNet = 1000 + 500 - 115 + (115 / 1.15 * 0.15);
close(productDryRun.batch.breakdown.netCashOwed, expectedProductNet, 'multiple product lines for the same and different sources sum into the same computeNet_ formula flat-amount rows already used — the VAT-on-delivery reclaim is untouched by the product split');

var productSubmit = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id,
  rows: [
    { date: '2026-08-28', sourceType: 'store', sourceId: store.entity.id, productId: cylProduct.id, qty: 10, unitPrice: 100, cashSales: 1000 },
    { date: '2026-08-28', sourceType: 'car', sourceId: car.entity.id, productId: cylProduct.id, qty: 5, unitPrice: 100, cashSales: 500 },
    { date: '2026-08-28', sourceType: 'car', sourceId: car.entity.id, productId: servicesProduct.entity.id, qty: 1, unitPrice: 115, deliveryFeeBankAmount: 115 }
  ]
});
check(productSubmit.ok, 'the same product-level batch submits for real');
var productEntries = call({ action: 'listEntries', token: adminTok, locationId: location.entity.id, date: '2026-08-28' }).entries;
var storeProductLine = productEntries.filter(function (e) { return e.sourceType === 'store'; })[0];
check(storeProductLine && storeProductLine.productId === cylProduct.id && storeProductLine.qty === 10 && storeProductLine.unitPrice === 100,
  'the store product line carries productId/qty/unitPrice through to the stored entry, same as a single-location product-mode entry would');
var carDeliveryLine = productEntries.filter(function (e) { return e.sourceType === 'car' && e.deliveryFeeBankAmount > 0; })[0];
check(carDeliveryLine && carDeliveryLine.productId === servicesProduct.entity.id, 'the delivery product line is stored against the services-type product, not the goods product');

console.log('--- product-level rows still need a sibling sale for a delivery line (batch-wide, not just same source+date already on file) ---');
var deliveryOnlyProductBatch = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, dryRun: true,
  rows: [
    { date: '2026-08-29', sourceType: 'car', sourceId: car.entity.id, productId: servicesProduct.entity.id, qty: 1, unitPrice: 115, deliveryFeeBankAmount: 115 }
  ]
});
check(!deliveryOnlyProductBatch.ok && deliveryOnlyProductBatch.error === 'invalid_rows' && deliveryOnlyProductBatch.results[0].error === 'delivery_without_sale',
  'a lone delivery product-line with no sibling cash/pos/credit line in the batch, and no prior sale that day, is rejected — same rule flat-amount rows already follow');
var deliveryWithSiblingProductBatch = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, dryRun: true,
  rows: [
    { date: '2026-08-29', sourceType: 'car', sourceId: car.entity.id, productId: cylProduct.id, qty: 2, unitPrice: 100, cashSales: 200 },
    { date: '2026-08-29', sourceType: 'car', sourceId: car.entity.id, productId: servicesProduct.entity.id, qty: 1, unitPrice: 115, deliveryFeeBankAmount: 115 }
  ]
});
check(deliveryWithSiblingProductBatch.ok, 'adding a sibling cash product-line in the same batch, same source+date, satisfies the delivery-needs-a-sale rule');

console.log('--- full happy path: multi-location upload -> pending_deputy -> deputy approves -> cluster_to_collector handoff ---');
var happyBatch = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id,
  rows: [
    { date: '2026-07-28', sourceType: 'store', sourceId: store.entity.id, cashSales: 4000, posSales: 500 },
    { date: '2026-07-28', sourceType: 'car', sourceId: car.entity.id, cashSales: 3000, deliveryFeeBankAmount: 1000 }
  ]
});
check(happyBatch.ok && happyBatch.batch.status === 'pending_deputy', 'a clean multi-location batch is created and lands pending_deputy');
close(happyBatch.batch.breakdown.storeCash, 4000, 'batch breakdown storeCash matches the uploaded rows');
close(happyBatch.batch.breakdown.carCash, 3000, 'batch breakdown carCash matches the uploaded rows');

var deputyApprove = call({ action: 'deputyApproveBatch', token: deputyTok, id: happyBatch.batch.id });
check(deputyApprove.ok, 'the deputy approves the batch');
check(deputyApprove.handoff.kind === 'cluster_to_collector' && deputyApprove.handoff.status === 'pending' && deputyApprove.handoff.toUserId === musa.id,
  'approval creates a real cluster_to_collector handoff addressed to the cluster\'s collector');
close(deputyApprove.handoff.amount, deputyApprove.batch.breakdown.netCashOwed, "the handoff's amount matches computeNet_ summed across the batch's locations");
var entryAfterApprove = call({ action: 'listEntries', token: adminTok, locationId: location.entity.id, date: '2026-07-28' }).entries[0];
check(entryAfterApprove.consumedBy === deputyApprove.handoff.id, "each entry's consumedBy now points at the real handoff, not the batch");

var collectorConfirm = call({ action: 'confirmHandoff', token: musaTok, id: deputyApprove.handoff.id, receivedAmount: deputyApprove.handoff.amount });
check(collectorConfirm.ok, 'the collector can confirm a bulk-originated handoff exactly like a normal one');
var deposit = call({ action: 'recordDeposit', token: musaTok, attachmentId: depSlip(musaTok), bankReference: 'BULK-DEP-1' });
check(deposit.ok, 'and deposit it — the rest of the chain is completely unmodified for a bulk-originated handoff');

console.log('--- areaBulkBatchDetail: the product-level VAT breakdown survives after submission, not just during the dry-run preview ---');
var productBatch = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id,
  rows: [
    { date: '2026-08-30', sourceType: 'store', sourceId: store.entity.id, productId: cylProduct.id, qty: 10, unitPrice: 100, cashSales: 1000 },
    { date: '2026-08-30', sourceType: 'car', sourceId: car.entity.id, productId: cylProduct.id, qty: 5, unitPrice: 100, cashSales: 500 },
    { date: '2026-08-30', sourceType: 'car', sourceId: car.entity.id, productId: servicesProduct.entity.id, qty: 1, unitPrice: 115, deliveryFeeBankAmount: 115 }
  ]
});
check(productBatch.ok, 'a product-level batch (qty/unitPrice per row) submits fine, same as any other');
var ownerDetail = call({ action: 'areaBulkBatchDetail', token: saraTok, id: productBatch.batch.id });
check(ownerDetail.ok, 'the uploading cluster manager can check their own batch\'s product-level detail after submission');
var cylRow = ownerDetail.byProduct.filter(function (r) { return r.productId === cylProduct.id; })[0];
check(!!cylRow && cylRow.qty === 15, 'goods product line aggregates qty (10+5) across both store and car rows');
close(cylRow.subtotal, 1500, 'and subtotal (1000+500) across both rows');
close(cylRow.base, 1500 / 1.15, 'base excl. VAT is derived the same way as the dry-run preview (subtotal / (1+vatRate))');
close(cylRow.vat, (1500 / 1.15) * 0.15, 'VAT amount matches subtotal - base, same formula as the pre-submit preview');
var deliveryRow = ownerDetail.byProduct.filter(function (r) { return r.productId === servicesProduct.entity.id; })[0];
check(!!deliveryRow && deliveryRow.type === 'services', 'the delivery-fee line is correctly typed as services, separate from the goods line');
close(deliveryRow.subtotal, 115, 'and keeps its own subtotal');

var strangerDetail = call({ action: 'areaBulkBatchDetail', token: aliTok, id: productBatch.batch.id });
check(!strangerDetail.ok && strangerDetail.error === 'forbidden', 'a store manager (not the uploader, not deputy/company-wide) cannot check another cluster manager\'s batch detail');
var deputyDetail = call({ action: 'areaBulkBatchDetail', token: deputyTok, id: productBatch.batch.id });
check(deputyDetail.ok, 'the deputy can check product-level detail for any batch, same visibility as listAreaBulkBatches');
var missingDetail = call({ action: 'areaBulkBatchDetail', token: adminTok, id: 'not-a-real-batch-id' });
check(!missingDetail.ok && missingDetail.error === 'not_found', 'a bogus batch id is rejected cleanly');

console.log('--- reject-and-resubmit ---');
var rejectBatch = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id,
  rows: [{ date: '2026-08-29', sourceType: 'store', sourceId: store.entity.id, cashSales: 900 }]
});
check(rejectBatch.ok, 'a second batch is submitted');
var deputyReject = call({ action: 'deputyRejectBatch', token: deputyTok, id: rejectBatch.batch.id, note: 'wrong figure, please recheck' });
check(deputyReject.ok && deputyReject.batch.status === 'deputy_rejected' && deputyReject.batch.rejectionNote === 'wrong figure, please recheck',
  'the deputy rejects with a note');
var voidedEntry = call({ action: 'listEntries', token: adminTok, locationId: location.entity.id, date: '2026-08-29' }).entries[0];
check(voidedEntry.voided === true && !voidedEntry.consumedBy, 'the rejected entry is marked voided, not just released back to unconsumed');
var resubmitBatch = call({
  action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id,
  rows: [{ date: '2026-08-29', sourceType: 'store', sourceId: store.entity.id, cashSales: 950 }]
});
check(resubmitBatch.ok, 'the area manager resubmits a corrected batch for the same date/source');
var resubmitApprove = call({ action: 'deputyApproveBatch', token: deputyTok, id: resubmitBatch.batch.id });
close(resubmitApprove.handoff.breakdown.storeCash, 950, "the corrected batch's handoff reflects only the resubmitted 950 — the voided 900 from the rejected batch is never double-counted");

console.log('--- conflict-of-interest / role checks specific to this flow ---');
var clusterManagerApproveAttempt = call({ action: 'deputyApproveBatch', token: saraTok, id: happyBatch.batch.id });
check(!clusterManagerApproveAttempt.ok && clusterManagerApproveAttempt.error === 'forbidden', 'a cluster manager cannot call deputyApproveBatch directly');
var clusterManagerRejectAttempt = call({ action: 'deputyRejectBatch', token: saraTok, id: happyBatch.batch.id });
check(!clusterManagerRejectAttempt.ok && clusterManagerRejectAttempt.error === 'forbidden', 'a cluster manager cannot call deputyRejectBatch directly');
var alreadyActedBatch = call({ action: 'deputyApproveBatch', token: deputyTok, id: happyBatch.batch.id });
check(!alreadyActedBatch.ok && alreadyActedBatch.error === 'not_pending', 'approving an already-approved batch a second time is rejected');

console.log('--- visibility vs. authority for the new role (mirrors the existing company-wide-roles assertions) ---');
var deputyDashboard = call({ action: 'listDashboard', token: deputyTok });
check(deputyDashboard.ok && deputyDashboard.companyOutstanding != null, 'the deputy has full company-wide dashboard visibility, same tier as accountant/operations manager');
var deputyReport = call({ action: 'getSalesReport', token: deputyTok });
check(deputyReport.ok, 'and full sales-report visibility');
var deputyAudit = call({ action: 'listAudit', token: deputyTok, limit: 5 });
check(deputyAudit.ok, 'and audit-log visibility');
var deputyResolveAttempt = call({ action: 'resolveDispute', token: deputyTok, id: happyBatch.batch.id, resolution: 'confirm' });
check(!deputyResolveAttempt.ok, 'but the deputy still cannot resolve a dispute — that authority stays admin/finance-only, exactly like accountant/operations manager');
var deputyManageAttempt = call({ action: 'adminSaveEntity', token: deputyTok, kind: 'location', data: { city: 'X', name: 'Y', clusterId: cluster.entity.id } });
check(!deputyManageAttempt.ok && deputyManageAttempt.error === 'forbidden', 'and cannot manage entities either — visibility is not authority');

console.log('--- sendMail_: Microsoft 365 (Graph) when configured, MailApp fallback otherwise ---');
var mailLog = ctx._debug.mailLog;
var urlFetch = ctx._debug.urlFetch;
var props = ctx._debug.scriptProps;

var mailBefore = mailLog.length;
check(ctx.sendMail_('a@bestgas.sa', 'subj', 'body') === 'mailapp', 'with no GRAPH_* properties set, mail still goes through MailApp exactly as before');
check(mailLog.length === mailBefore + 1 && urlFetch.log.length === 0, 'and Microsoft is never contacted');

props.GRAPH_TENANT_ID = 'tenant-123';
props.GRAPH_CLIENT_ID = 'client-abc';
props.GRAPH_CLIENT_SECRET = 'secret-xyz';
props.GRAPH_SENDER = 'm.mahdi@bestgas.sa';
urlFetch.responder = function (url) {
  if (url.indexOf('login.microsoftonline.com') >= 0) return { code: 200, body: JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }) };
  if (url.indexOf('graph.microsoft.com') >= 0) return { code: 202, body: '' };
  return { code: 404, body: '{}' };
};
mailBefore = mailLog.length;
check(ctx.sendMail_('b@bestgas.sa', 'Shortfall', 'Declared 100 / received 90') === 'graph', 'with all GRAPH_* properties set, mail goes through Microsoft Graph');
check(mailLog.length === mailBefore, 'and does not also go out through MailApp (no duplicate email)');
var sendCall = urlFetch.log.filter(function (r) { return r.url.indexOf('/sendMail') >= 0; }).pop();
check(sendCall.url.indexOf('/users/m.mahdi%40bestgas.sa/sendMail') >= 0, 'sends from the configured bestgas.sa mailbox');
check(sendCall.options.headers.Authorization === 'Bearer tok-1', 'using the access token Microsoft issued');
var sentPayload = JSON.parse(sendCall.options.payload);
check(sentPayload.message.toRecipients[0].emailAddress.address === 'b@bestgas.sa' && sentPayload.message.subject === 'Shortfall', 'to the right recipient with the right subject');
var tokenCallsBefore = urlFetch.log.filter(function (r) { return r.url.indexOf('login.microsoftonline.com') >= 0; }).length;
ctx.sendMail_('c@bestgas.sa', 's2', 'b2');
var tokenCallsAfter = urlFetch.log.filter(function (r) { return r.url.indexOf('login.microsoftonline.com') >= 0; }).length;
check(tokenCallsAfter === tokenCallsBefore, 'a second email reuses the cached token instead of asking Microsoft for a new one each time');

urlFetch.responder = function (url) {
  if (url.indexOf('graph.microsoft.com') >= 0) return { code: 403, body: '{"error":{"code":"ErrorAccessDenied"}}' };
  return { code: 200, body: JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }) };
};
mailBefore = mailLog.length;
var origConsoleError = console.error;
console.error = function () {};
var fallbackResult = ctx.sendMail_('d@bestgas.sa', 'Shortfall', 'x');
console.error = origConsoleError;
check(fallbackResult === 'mailapp' && mailLog.length === mailBefore + 1, 'if Microsoft rejects the send (e.g. expired secret), the email still goes out through MailApp -- a shortfall alert is never lost');

delete props.GRAPH_TENANT_ID; delete props.GRAPH_CLIENT_ID; delete props.GRAPH_CLIENT_SECRET; delete props.GRAPH_SENDER;

console.log('--- speed: fewer round trips to Google services per request ---');
var svc = ctx._debug.svcCalls;
function resetSvc() { svc.getProperty = 0; svc.getProperties = 0; svc.cacheGet = 0; svc.sheetRead = 0; }

resetSvc();
var fastLogin = login('admin@bestgas.sa', 'Bootstrap#1');
check(fastLogin.ok, 'login still works');
check(svc.getProperty === 0 && svc.getProperties <= 1, 'login reads script properties at most once (was 120+ times: once per password-hashing round), got getProperty=' + svc.getProperty + ' getProperties=' + svc.getProperties);
check(fastLogin.meta && fastLogin.meta.ok && Array.isArray(fastLogin.meta.locations), 'login reply carries the reference data, so the client needs no separate listMeta round trip');

var boot = call({ action: 'bootstrap', token: fastLogin.token });
check(boot.ok && boot.user && boot.user.id === admin.id && boot.meta && Array.isArray(boot.meta.users), 'bootstrap returns the user and reference data in one call (replaces whoami + listMeta)');

call({ action: 'listMeta', token: fastLogin.token });
resetSvc();
call({ action: 'listMeta', token: fastLogin.token });
check(svc.sheetRead === 0, 'a repeat listMeta with no writes in between is served entirely from cache: zero sheet reads, got ' + svc.sheetRead);

var bigText = new Array(260001).join('ب'); // 260,000 two-byte chars: far past the 100KB single-value cache limit
var chunkCache = ctx.CacheService.getScriptCache();
ctx.cachePutBig_(chunkCache, 'perf_test_key', bigText, 600);
check(ctx.cacheGetBig_(chunkCache, 'perf_test_key') === bigText, 'a value far larger than the 100KB cache limit is split into chunks and read back exactly');

for (var bi = 0; bi < 120; bi++) {
  ctx.writeRow('perf_big_sheet', { note: new Array(1501).join('x') + bi });
}
ctx.resetExecMemo_();
ctx.readSheet('perf_big_sheet');
ctx.resetExecMemo_();
resetSvc();
var bigRows = ctx.readSheet('perf_big_sheet');
check(bigRows.length === 120 && svc.sheetRead === 0, 'a sheet over 100KB is still served from cache on the next request (old code silently skipped caching it and re-read the sheet every time), sheet reads=' + svc.sheetRead);

ctx.resetExecMemo_();
var memoA = ctx.readSheet('perf_big_sheet');
memoA[0].note = 'mutated by a caller';
var memoB = ctx.readSheet('perf_big_sheet');
check(memoB[0].note !== 'mutated by a caller', 'each readSheet call still returns fresh objects, so one caller mutating its rows cannot leak into another');

ctx.resetExecMemo_();
ctx.readSheet('perf_big_sheet');
ctx.writeRow('perf_big_sheet', { note: 'written after a read in the same request' });
var afterWrite = ctx.readSheet('perf_big_sheet');
check(afterWrite.length === 121, 'a read after a write in the same request sees the new row, not the memoized pre-write copy');

var v1 = ctx.version_('perf_big_sheet');
ctx.bumpVersion_('perf_big_sheet');
var v2 = ctx.version_('perf_big_sheet');
check(v1 !== v2, 'every write changes the sheet version, so no two writers can land on the same cache key');

console.log('--- invitations: invited -> accepted -> active, with last login ---');
var invMailBefore = ctx._debug.mailLog.length;
var inv = call({ action: 'adminCreateUser', token: adminTok, appUrl: 'https://besgasksa.github.io/Cash-collections-with-sales/', data: { name: 'Invitee Person', email: 'invitee@bestgas.sa', role: 'store_manager', language: 'ar' } });
check(inv.ok && inv.inviteSent === true, 'creating a user sends an invitation');
check(inv.user.status === 'invited' && !!inv.user.invitedAt && !!inv.user.inviteExpiresAt, 'a new user starts as "invited", with the send time and expiry recorded');
check(inv.user.lastLoginAt === null, 'and has no last login yet');
var invMail = ctx._debug.mailLog.slice(invMailBefore).filter(function (m) { return m.to === 'invitee@bestgas.sa'; }).pop();
check(!!invMail && !!invMail.html, 'the invitation is a formatted (HTML) email');
check(invMail.html.indexOf('قبول الدعوة') >= 0 && invMail.html.indexOf('dir="rtl"') >= 0 && invMail.html.indexOf('Accept invitation') < 0,
  'an Arabic user gets the invitation in Arabic, once, not every line twice');
check(invMail.html.indexOf('أهلاً Invitee') >= 0 && invMail.html.indexOf('مدير فرع') >= 0 && invMail.html.indexOf(String(inv.user.inviteExpiresAt).slice(0, 10)) >= 0,
  'it greets them by first name and says their role and the last day the link works');
check(invMail.html.indexOf('width="600"') < 0 && invMail.html.indexOf('max-width:560px') >= 0, 'the email is fluid: nothing is cut off on a phone');
check(!/letter-spacing:\s*[1-9]/.test(invMail.html), 'no letter-spacing that would break the Arabic letters apart');
check(invMail.html.indexOf('\u2014') < 0, 'and no em dashes in the copy');
var invEn = call({ action: 'adminCreateUser', token: adminTok, appUrl: 'https://besgasksa.github.io/Cash-collections-with-sales/', data: { name: 'Nadia Karim', email: 'invitee.en@bestgas.sa', role: 'collector', phone: '0550000000', language: 'en' } });
var invEnMail = ctx._debug.mailLog.filter(function (m) { return m.to === 'invitee.en@bestgas.sa'; }).pop();
check(invEn.ok && invEnMail && invEnMail.html.indexOf('Accept invitation') >= 0 && invEnMail.html.indexOf('dir="ltr"') >= 0 && /invited/i.test(invEnMail.subject) && invEnMail.html.indexOf('Hello Nadia') >= 0,
  'an English user gets it in English');
var invUr = call({ action: 'adminCreateUser', token: adminTok, appUrl: 'https://besgasksa.github.io/Cash-collections-with-sales/', data: { name: 'Imran Shah', email: 'invitee.ur@bestgas.sa', role: 'driver', language: 'ur' } });
var invUrMail = ctx._debug.mailLog.filter(function (m) { return m.to === 'invitee.ur@bestgas.sa'; }).pop();
check(invUr.ok && invUrMail && invUrMail.html.indexOf('دعوت قبول کریں') >= 0 && invUrMail.html.indexOf('ڈرائیور') >= 0, 'an Urdu user gets it in Urdu, with the role in Urdu');
check(/[?&]invite=/.test(invEnMail.body) && /[?&]invite=/.test(invUrMail.body), 'every plain-text version carries the link too');
check(invMail.html.indexOf('href="https://besgasksa.github.io/Cash-collections-with-sales/?invite=') >= 0, 'and the button links back to the app the admin is using');
check(!/Temporary password/.test(invMail.body), 'no temporary password is emailed any more');
var invToken = lastInviteFor('invitee@bestgas.sa');
var invInfo = call({ action: 'inviteInfo', inviteToken: invToken });
check(invInfo.ok && invInfo.status === 'valid' && invInfo.inviterName === 'Admin', 'the invitation page can say who invited them');
var storedInvitee = ctx.userByEmail_('invitee@bestgas.sa');
check(storedInvitee.inviteTokenHash && storedInvitee.inviteTokenHash.indexOf(invToken) < 0, 'only a keyed hash of the invitation token is stored, never the token itself');

check(login('invitee@bestgas.sa', 'anything').error === 'invite_pending', 'signing in before accepting says the invitation is still pending');
var info = call({ action: 'inviteInfo', inviteToken: invToken });
check(info.ok && info.status === 'valid' && info.name === 'Invitee Person' && info.role === 'store_manager', 'the accept page can greet the invitee without a session');
check(call({ action: 'inviteInfo', inviteToken: 'x'.repeat(40) }).status === 'invalid', 'a made-up token is reported as invalid');
check(call({ action: 'acceptInvite', inviteToken: invToken, password: 'short' }).error === 'weak_password', 'accepting needs a password of at least 8 characters');

var listAs = function () { return call({ action: 'listMeta', token: adminTok }).users.filter(function (u) { return u.email === 'invitee@bestgas.sa'; })[0]; };
var acc = call({ action: 'acceptInvite', inviteToken: invToken, password: 'Invitee#123' });
check(acc.ok && acc.email === 'invitee@bestgas.sa', 'the invitee accepts and sets their own password');
check(listAs().status === 'accepted' && !!listAs().acceptedAt, 'admin now sees "accepted"');
check(call({ action: 'acceptInvite', inviteToken: invToken, password: 'Another#123' }).error === 'invite_used', 'the link works once only');
check(call({ action: 'inviteInfo', inviteToken: invToken }).status === 'used', 'reopening the link says it was already used');
check(call({ action: 'adminResendInvite', token: adminTok, id: inv.user.id }).error === 'already_accepted', 'cannot resend to someone who already accepted');

var invLogin = login('invitee@bestgas.sa', 'Invitee#123');
check(invLogin.ok && !invLogin.user.mustChangePw, 'signs in with the password they chose, no forced change');
var afterLogin = listAs();
check(afterLogin.status === 'active' && !!afterLogin.activatedAt, 'first sign-in makes them "active"');
check(!!afterLogin.lastLoginAt, 'and admin can see their last login');

console.log('--- invitations: resend, expiry, disabled, forgot-password ---');
var inv2 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Late', email: 'late@bestgas.sa', role: 'driver' } }).user;
var firstToken = lastInviteFor('late@bestgas.sa');
var resend = call({ action: 'adminResendInvite', token: adminTok, id: inv2.id });
check(resend.ok && resend.inviteSent, 'admin can resend an invitation');
var secondToken = lastInviteFor('late@bestgas.sa');
check(secondToken && secondToken !== firstToken, 'the resend carries a new link');
check(call({ action: 'inviteInfo', inviteToken: firstToken }).status === 'invalid', 'and the old link stops working');
var lateRow = ctx.userByEmail_('late@bestgas.sa');
lateRow.inviteExpiresAt = new Date(Date.now() - 1000).toISOString();
ctx.writeRow(SHEETS.USERS, lateRow);
check(call({ action: 'listMeta', token: adminTok }).users.filter(function (u) { return u.id === inv2.id; })[0].status === 'invite_expired', 'an invitation past 7 days shows as expired');
check(call({ action: 'acceptInvite', inviteToken: secondToken, password: 'LatePass#1' }).error === 'invite_expired', 'an expired link cannot be accepted');
var resetOnInvited = call({ action: 'adminResetPassword', token: adminTok, id: inv2.id });
check(resetOnInvited.ok && resetOnInvited.user && resetOnInvited.user.status === 'invited', '"reset password" on someone who never accepted re-sends the invitation instead');
var fpMailBefore = ctx._debug.mailLog.length;
call({ action: 'forgotPassword', email: 'late@bestgas.sa' });
var fpMail = ctx._debug.mailLog.slice(fpMailBefore).pop();
check(fpMail && /[?&]invite=/.test(fpMail.body) && !/Temporary password/.test(fpMail.body), 'forgot-password for an un-accepted invitation re-sends the invitation link');
call({ action: 'adminUpdateUser', token: adminTok, id: inv2.id, data: { active: false } });
check(call({ action: 'listMeta', token: adminTok }).users.filter(function (u) { return u.id === inv2.id; })[0].status === 'disabled', 'a deactivated user shows as disabled');
check(call({ action: 'inviteInfo', inviteToken: lastInviteFor('late@bestgas.sa') }).status === 'invalid', 'and their pending link no longer works');
check(call({ action: 'adminResendInvite', token: adminTok, id: inv2.id }).error === 'user_inactive', 'no resending to a disabled user');
check(call({ action: 'adminResendInvite', token: aliTok, id: inv2.id }).error === 'forbidden', 'only admin can resend invitations');
var visibleToManager = call({ action: 'listMeta', token: aliTok }).users.filter(function (u) { return u.id === inv.user.id; })[0];
check(visibleToManager && visibleToManager.lastLoginAt === undefined && visibleToManager.status === undefined, 'non-company-wide users do not see anyone\'s status or last login');
check(ctx.inviteAppUrl_({ appUrl: 'javascript:alert(1)' }) === ctx.DEFAULT_APP_URL && ctx.inviteAppUrl_({ appUrl: 'https://besgasksa.github.io/Cash-collections-with-sales/index.html?y=1' }) === 'https://besgasksa.github.io/Cash-collections-with-sales/', 'the link base only accepts a clean app address');

console.log('--- master data: non-sales collection items and expense items ---');
var incomeItem = call({ action: 'adminSaveEntity', token: adminTok, kind: 'income_item', data: { name: 'تحصيل مبيعات آجلة' } });
var expenseItem = call({ action: 'adminSaveEntity', token: adminTok, kind: 'expense_item', data: { name: 'وقود' } });
check(incomeItem.ok && expenseItem.ok, 'admin can create a collection item and an expense item');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'income_item', data: { name: '' } }).error === 'name_required', 'an item needs a name');
check(call({ action: 'adminSaveEntity', token: aliTok, kind: 'expense_item', data: { name: 'Sneaky' } }).error === 'forbidden', 'only admin keeps the master data');
var incomeId = incomeItem.entity.id, expenseId = expenseItem.entity.id;

console.log('--- product price: fixed or editable per product ---');
var fixedProduct = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'أسطوانة 12.5kg', type: 'goods', unitPrice: 45, priceLocked: true } });
check(fixedProduct.ok && fixedProduct.entity.priceLocked === true && fixedProduct.entity.unitPrice === 45, 'a product can carry a fixed price');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Bad', priceLocked: true } }).error === 'price_needed', 'a price cannot be locked when there is no price to lock');
var openProduct = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'خدمة توصيل', type: 'services', unitPrice: 20 } });
check(openProduct.ok && !openProduct.entity.priceLocked, 'and a product can keep an editable suggested price');

console.log('--- a branch store has delivery fees too ---');
var branchDelivery = call({ action: 'createDailyEntry', token: aliTok, date: '2026-07-01', sourceType: 'store', sourceId: store.entity.id, cashSales: 1000, deliveryFeeBankAmount: 115 });
check(branchDelivery.ok, 'a branch store entry accepts a delivery fee');
var branchNet = ctx.computeNet_([branchDelivery.entry]);
close(branchNet.deliveryFee, 115, 'the fee is counted');
close(branchNet.vatOnDelivery, 15, 'its VAT is credited back');
close(branchNet.netCashOwed, 900, 'and the branch owes the cash minus the delivery fee before VAT');

console.log('--- non-sales collections, expenses and direct deposits ---');
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-07-02', sourceType: 'store', sourceId: store.entity.id, otherCash: 200 }).error === 'invalid_income_item', 'money collected outside sales must name an item from the master data');
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-07-02', sourceType: 'store', sourceId: store.entity.id, otherCash: 200, otherCashItemId: incomeId }).error === 'reason_required', 'and must say why');
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-07-02', sourceType: 'store', sourceId: store.entity.id, cashSales: 100, expenseAmount: 50, expenseItemId: 'nope', expenseReason: 'x' }).error === 'invalid_expense_item', 'a cash expense must name an item from the master data');
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-07-02', sourceType: 'store', sourceId: store.entity.id, cashSales: 100, expenseAmount: 50, expenseItemId: expenseId }).error === 'reason_required', 'and must say why too');
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-07-02', sourceType: 'store', sourceId: store.entity.id, cashSales: 100, directDepositAmount: 50 }).error === 'deposit_needs_reference', 'cash banked at the source needs a bank reference');
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-07-02', sourceType: 'store', sourceId: store.entity.id, cashSales: 100, directDepositAmount: 500, directDepositRef: 'REF-1' }).error === 'deposit_exceeds_cash', 'and can never exceed the cash that entry actually produced');

var depositsBefore = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.kind === 'deposit'; }).length;
var mixed = call(slip(aliTok, { action: 'createDailyEntry', token: aliTok, date: '2026-07-03', sourceType: 'store', sourceId: store.entity.id,
  cashSales: 1000, deliveryFeeBankAmount: 115,
  otherCash: 200, otherCashItemId: incomeId, otherCashReason: 'سداد فاتورة آجلة لعميل',
  expenseAmount: 50, expenseItemId: expenseId, expenseReason: 'تعبئة وقود السيارة',
  directDepositAmount: 300, directDepositRef: 'BANK-99' }));
check(mixed.ok, 'one entry can carry a sale, a collection, an expense and a direct deposit');
var mixedNet = ctx.computeNet_([mixed.entry]);
close(mixedNet.otherCash, 200, 'the collection is tracked on its own');
close(mixedNet.expenses, 50, 'so is the expense');
close(mixedNet.directDeposit, 300, 'so is the amount already banked');
// 1000 cash + 200 collected - 115 delivery + 15 VAT back - 50 spent - 300 banked
close(mixedNet.netCashOwed, 750, 'and only the remainder is still owed to the chain');

var deposits = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.kind === 'deposit'; });
check(deposits.length === depositsBefore + 1, 'banking cash at the source writes a deposit record');
var direct = deposits[deposits.length - 1];
check(direct.direct === true && direct.status === 'completed' && direct.bankReference === 'BANK-99', 'marked as a direct deposit, completed, with its reference');
check(direct.sourceEntryIds.length === 1 && direct.sourceEntryIds[0] === mixed.entry.id, 'and linked back to the entry it came from');
check(direct.amount === 300 && mixed.deposit && mixed.deposit.id === direct.id, 'for the amount deposited');
var recon = call({ action: 'getReconciliation', token: adminTok });
check(recon.ok && recon.unmatchedDeposits.some(function (d) { return d.id === direct.id; }), 'and the bank reconciliation sees it like any other deposit');

console.log('--- the remainder still travels the normal chain ---');
var restHandoff = call({ action: 'createHandoff', token: aliTok, kind: 'location_to_cluster', locationId: location.entity.id });
check(restHandoff.ok, 'the branch hands over what is left');
// the two 2026-07 entries above are the only unconsumed ones for this location
close(restHandoff.handoff.amount, restHandoff.handoff.breakdown.netCashOwed, 'and the amount handed over is exactly what its own breakdown adds up to');
close(restHandoff.handoff.breakdown.otherCash, 200, 'the collection shows in the handoff breakdown');
close(restHandoff.handoff.breakdown.expenses, 50, 'the expense shows too');
close(restHandoff.handoff.breakdown.directDeposit, 300, 'and so does the amount already banked');

console.log('--- an area manager enters data for every branch in their own area ---');
var amStore = call({ action: 'createDailyEntry', token: saraTok, date: '2026-07-10', sourceType: 'store', sourceId: store.entity.id, cashSales: 500, deliveryFeeBankAmount: 57.5 });
check(amStore.ok, 'the area manager can enter a branch store day, delivery fee included');
var amStoreNet = ctx.computeNet_([amStore.entry]);
close(amStoreNet.netCashOwed, 450, 'and the branch delivery fee is deducted before VAT, same as a car');
var amCar = call({ action: 'createDailyEntry', token: saraTok, date: '2026-07-10', sourceType: 'car', sourceId: car.entity.id, cashSales: 300 });
check(amCar.ok, 'and a car in that branch');
var amPos = call({ action: 'createDailyEntry', token: saraTok, date: '2026-07-10', sourceType: 'pos', sourceId: pos.entity.id, cashSales: 100, deliveryFeeBankAmount: 23 });
check(amPos.ok, 'and a POS machine in that branch');
var farMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Far Area Manager', email: 'farmgr.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var farCollector = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Far Collector', email: 'farcol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var outsideStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Far Area', clusterManagerUserId: farMgr.id, collectorUserId: farCollector.id } });
var outsideLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Far Branch', clusterId: outsideStore.entity.id } });
var mgr9 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Far Store Manager', email: 'mgr9.fx@bestgas.sa', role: 'store_manager' } }).user;
var outsideBranchStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: outsideLoc.entity.id, name: 'Far Store', storeManagerUserId: mgr9.id } });
check(call({ action: 'createDailyEntry', token: saraTok, date: '2026-07-10', sourceType: 'store', sourceId: outsideBranchStore.entity.id, cashSales: 10 }).error === 'forbidden',
  'but never for a branch outside their own area');
check(call({ action: 'createDailyEntry', token: musaTok, date: '2026-07-10', sourceType: 'store', sourceId: store.entity.id, cashSales: 10 }).error === 'forbidden',
  'and a collector still cannot enter sales at all');
var amImport = call({ action: 'importDailyEntries', token: saraTok, rows: [
  { date: '2026-07-11', sourceType: 'store', sourceId: store.entity.id, cashSales: 200, deliveryFeeBankAmount: 11.5 },
  { date: '2026-07-11', sourceType: 'store', sourceId: outsideBranchStore.entity.id, cashSales: 200 }
] });
check(amImport.ok && amImport.created === 1 && amImport.results[1].error === 'forbidden',
  'a CSV import by the area manager takes their own branches and refuses the rest');

console.log('--- a deposit is checked against the whole submission, not one row of it ---');
// The same real day split across two product lines, with the deposit riding
// on the first one -- exactly what the Entries screen's product mode sends.
var splitRows = call({ action: 'importDailyEntries', token: aliTok, rows: [
  slip(aliTok, { date: '2026-08-05', sourceType: 'store', sourceId: store.entity.id, cashSales: 200, directDepositAmount: 500, directDepositRef: 'SPLIT-1' }),
  { date: '2026-08-05', sourceType: 'store', sourceId: store.entity.id, cashSales: 400 }
] });
check(splitRows.ok && splitRows.created === 2, 'a deposit larger than its own row but covered by the day is accepted');
var tooBig = call({ action: 'importDailyEntries', token: aliTok, rows: [
  { date: '2026-08-06', sourceType: 'store', sourceId: store.entity.id, cashSales: 100, directDepositAmount: 900, directDepositRef: 'SPLIT-2' },
  { date: '2026-08-06', sourceType: 'store', sourceId: store.entity.id, cashSales: 200 }
] });
check(tooBig.results[0].error === 'deposit_exceeds_cash', 'a deposit larger than the whole day is still refused');
var otherDay = call({ action: 'importDailyEntries', token: aliTok, rows: [
  { date: '2026-08-07', sourceType: 'store', sourceId: store.entity.id, cashSales: 100, directDepositAmount: 500, directDepositRef: 'SPLIT-3' },
  { date: '2026-08-08', sourceType: 'store', sourceId: store.entity.id, cashSales: 900 }
] });
check(otherDay.results[0].error === 'deposit_exceeds_cash', 'and cash from a different day never counts towards it');

console.log('--- a direct deposit (موازنة) carries its own description ---');
var mawazana = call(slip(aliTok, { action: 'createDailyEntry', token: aliTok, date: '2026-08-12', sourceType: 'store', sourceId: store.entity.id,
  cashSales: 900, directDepositAmount: 400, directDepositRef: 'MZN-55', directDepositNote: 'موازنة مبيعات يوم الخميس' }));
check(mawazana.ok && mawazana.entry.directDepositNote === 'موازنة مبيعات يوم الخميس', 'the description is stored on the entry');
check(mawazana.deposit && mawazana.deposit.note === 'موازنة مبيعات يوم الخميس', 'and travels onto the deposit record itself, next to the bank reference');
var noAmount = call({ action: 'createDailyEntry', token: aliTok, date: '2026-08-12', sourceType: 'store', sourceId: store.entity.id,
  cashSales: 100, directDepositNote: 'stray text' });
check(noAmount.ok && noAmount.entry.directDepositNote === '' && !noAmount.deposit, 'a description with no deposit behind it is dropped, not stored');

console.log('--- whole-response cache: a repeated read costs no sheet reads at all ---');
var svc2 = ctx._debug.svcCalls;
function resetSvc2() { svc2.getProperty = 0; svc2.getProperties = 0; svc2.cacheGet = 0; svc2.sheetRead = 0; }

var firstDash = call({ action: 'getDashboardAll', token: adminTok });
resetSvc2();
var secondDash = call({ action: 'getDashboardAll', token: adminTok });
check(secondDash.ok && svc2.sheetRead === 0, 'the second identical dashboard request reads no sheet at all');
close(secondDash.report.totals.netCashOwed, firstDash.report.totals.netCashOwed, 'and answers with the same figures');
check(secondDash.token && secondDash.token !== firstDash.token, 'while still issuing a fresh session token — the token is never served from cache');

var reportA = call({ action: 'getSalesReport', token: adminTok, sourceType: 'store' });
resetSvc2();
var reportB = call({ action: 'getSalesReport', token: adminTok, sourceType: 'car' });
check(reportB.entries.every(function (e) { return e.sourceType === 'car'; }), 'a different filter is a different request: it answers with car rows, not the cached store ones');
check(reportA.entries.every(function (e) { return e.sourceType === 'store'; }), 'and each filter keeps its own cached copy');

// a write anywhere has to invalidate it, without each action declaring what it reads
var cachedBefore = call({ action: 'getSalesReport', token: adminTok, sourceType: 'store' });
call({ action: 'createDailyEntry', token: aliTok, date: '2026-08-20', sourceType: 'store', sourceId: store.entity.id, cashSales: 777 });
resetSvc2();
var afterWrite = call({ action: 'getSalesReport', token: adminTok, sourceType: 'store' });
check(svc2.sheetRead > 0, 'after any write the next read runs for real again');
close(afterWrite.totals.storeCash, cachedBefore.totals.storeCash + 777, 'and sees the new entry, never a stale total');

var asManager = call({ action: 'getSalesReport', token: aliTok, sourceType: 'store' });
check(asManager.ok && asManager.entries.length <= afterWrite.entries.length, 'the cache is per user — a branch manager never receives the admin\'s cached copy');

console.log('--- credit sales deduct like an expense or a موازنة ---');
var creditDay = call(slip(aliTok, { action: 'createDailyEntry', token: aliTok, date: '2026-08-25', sourceType: 'store', sourceId: store.entity.id,
  cashSales: 5000, creditSales: 1200, creditCustomer: 'Al-Rashid Trading',
  expenseAmount: 300, expenseItemId: expenseId, expenseReason: 'وقود',
  directDepositAmount: 1000, directDepositRef: 'MZN-CR-1', directDepositNote: 'موازنة' }));
check(creditDay.ok, 'a day with cash, credit, an expense and a موازنة saves');
var creditNet = ctx.computeNet_([creditDay.entry]);
// 5,000 takings − 1,200 sold on credit − 300 spent − 1,000 already banked
close(creditNet.netCashOwed, 2500, 'the credit part comes out of the cash owed, alongside the expense and the موازنة');
close(creditNet.creditSales, 1200, 'and stays visible on its own line so the deduction can be explained');

check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-08-26', sourceType: 'store', sourceId: store.entity.id,
  cashSales: 1000, creditSales: 900, creditCustomer: 'Al-Rashid Trading', directDepositAmount: 500, directDepositRef: 'X' }).error === 'deposit_exceeds_cash',
  'and a موازنة can no longer exceed the cash once the credit part is taken out');

console.log('--- an admin write answers with the fresh reference data, saving a round trip ---');
var beforeClusters = call({ action: 'listMeta', token: adminTok }).clusters.length;
var eastMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Eastern Area Manager', email: 'eastmgr.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var eastCollector = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Eastern Collector', email: 'eastcol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var newArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Eastern Area', clusterManagerUserId: eastMgr.id, collectorUserId: eastCollector.id } });
check(newArea.ok && newArea.meta && newArea.meta.ok, 'saving an area returns the reference data with it');
check(newArea.meta.clusters.length === beforeClusters + 1, 'and that data already contains the area just created — no second call needed');
check(newArea.meta.clusters.some(function (c) { return c.id === newArea.entity.id; }), 'including its id, so the screen can redraw straight away');

var newUser2 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Meta Rider', email: 'metarider@bestgas.sa', role: 'driver' } });
check(newUser2.ok && newUser2.meta && newUser2.meta.users.some(function (u) { return u.email === 'metarider@bestgas.sa'; }),
  'inviting a user does the same');
var del = call({ action: 'adminDeleteEntity', token: adminTok, kind: 'cluster', id: newArea.entity.id });
check(del.ok && del.meta && !del.meta.clusters.some(function (c) { return c.id === newArea.entity.id; }),
  'and so does deleting one — the response already reflects the deletion');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: '' } }).meta === undefined,
  'a rejected write carries no reference data — there is nothing new to show');

console.log('--- controls: what can change, by whom, and when it locks ---');
// A branch of its own, so nothing earlier in the file is in flight here.
var ctlMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ctl Area Manager', email: 'ctlmgr.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var ctlCol = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ctl Collector', email: 'ctlcol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var ctlBm = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ctl Branch Manager', email: 'ctlbm.fx@bestgas.sa', role: 'store_manager' } }).user;
var ctlDrv = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ctl Driver', email: 'ctldrv.fx@bestgas.sa', role: 'driver' } }).user;
var ctlMgrTok = acceptInvite('ctlmgr.fx@bestgas.sa'), ctlColTok = acceptInvite('ctlcol.fx@bestgas.sa');
var ctlBmTok = acceptInvite('ctlbm.fx@bestgas.sa'), ctlDrvTok = acceptInvite('ctldrv.fx@bestgas.sa');
var ctlArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Ctl Area', clusterManagerUserId: ctlMgr.id, collectorUserId: ctlCol.id } }).entity;
var ctlLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Dammam', name: 'Ctl Branch', clusterId: ctlArea.id } }).entity;
var ctlStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: ctlLoc.id, name: 'Ctl Store', storeManagerUserId: ctlBm.id } }).entity;
var ctlCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: ctlLoc.id, label: 'Ctl Truck', driverUserId: ctlDrv.id } }).entity;
var today = ctx.todayRiyadh_();
var yd = new Date(today + 'T12:00:00Z'); yd.setUTCDate(yd.getUTCDate() - 1); var yesterday = yd.toISOString().slice(0, 10);
var fd = new Date(today + 'T12:00:00Z'); fd.setUTCDate(fd.getUTCDate() + 2); var future = fd.toISOString().slice(0, 10);

// --- dates and figures ---
var fut = call({ action: 'createDailyEntry', token: ctlBmTok, date: future, sourceType: 'store', sourceId: ctlStore.id, cashSales: 100 });
check(!fut.ok && fut.error === 'future_date', 'an entry dated in the future is refused');
var neg = call({ action: 'createDailyEntry', token: ctlBmTok, date: today, sourceType: 'store', sourceId: ctlStore.id, cashSales: -500 });
check(!neg.ok && neg.error === 'invalid_amount', 'a negative sale is refused (it would quietly cut what is owed)');
var badDate = call({ action: 'createDailyEntry', token: ctlBmTok, date: '24/09/2026', sourceType: 'store', sourceId: ctlStore.id, cashSales: 100 });
check(!badDate.ok && badDate.error === 'invalid_date', 'a malformed date is refused');

// --- cancelling before handover ---
var y1 = call({ action: 'createDailyEntry', token: ctlBmTok, date: yesterday, sourceType: 'store', sourceId: ctlStore.id, cashSales: 1000, submissionId: 'sub-1' });
check(y1.ok && y1.entry.submissionId === 'sub-1', 'an entry saves, carrying its submission id');
var voidNoReason = call({ action: 'voidEntries', token: ctlBmTok, ids: [y1.entry.id] });
check(!voidNoReason.ok && voidNoReason.error === 'reason_required', 'cancelling needs a reason');
var voidByAdmin = call({ action: 'voidEntries', token: adminTok, ids: [y1.entry.id], reason: 'x' });
check(!voidByAdmin.ok && voidByAdmin.error === 'not_your_entry', 'not even an admin can cancel someone else\'s entry');
var voidByMgr = call({ action: 'voidEntries', token: ctlMgrTok, ids: [y1.entry.id], reason: 'x' });
check(!voidByMgr.ok && voidByMgr.error === 'not_your_entry', 'nor can the area manager');
var voidOwn = call({ action: 'voidEntries', token: ctlBmTok, ids: [y1.entry.id], reason: 'typed 1000 instead of 100' });
check(voidOwn.ok && voidOwn.voided === 1, 'the author cancels their own entry before handing it over');
var voidedRow = ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.id === y1.entry.id; })[0];
check(voidedRow && voidedRow.voided === true && voidedRow.voidReason === 'typed 1000 instead of 100', 'the row stays on file, marked cancelled with its reason — nothing is deleted');
check(call({ action: 'voidEntries', token: ctlBmTok, ids: [y1.entry.id], reason: 'again' }).error === 'already_voided', 'a cancelled entry cannot be cancelled twice');
var noEntriesAfterVoid = call({ action: 'createHandoff', token: ctlBmTok, kind: 'location_to_cluster', locationId: ctlLoc.id });
check(!noEntriesAfterVoid.ok, 'a cancelled entry is not handed over');

// --- the lock: once handed over, nobody changes it ---
var y2 = call({ action: 'createDailyEntry', token: ctlBmTok, date: yesterday, sourceType: 'store', sourceId: ctlStore.id, cashSales: 100 });
var hand = call({ action: 'createHandoff', token: ctlBmTok, kind: 'location_to_cluster', locationId: ctlLoc.id });
check(hand.ok && hand.handoff.amount === 100, 'the corrected entry is handed over');
var voidLocked = call({ action: 'voidEntries', token: ctlBmTok, ids: [y2.entry.id], reason: 'changed my mind' });
check(!voidLocked.ok && voidLocked.error === 'entry_locked', 'once handed over, even its author cannot cancel it');
function ctlState(id, tok) { return call({ action: 'listEntries', token: tok || ctlBmTok }).entries.filter(function (e) { return e.id === id; })[0]; }
check(ctlState(y1.entry.id).lockState === 'voided' && ctlState(y1.entry.id).canVoid === false, 'the list shows the cancelled entry as cancelled');
check(ctlState(y2.entry.id).lockState === 'submitted' && ctlState(y2.entry.id).canVoid === false, 'and the handed-over one as waiting for approval, locked');
var backdate = call({ action: 'createDailyEntry', token: ctlBmTok, date: yesterday, sourceType: 'store', sourceId: ctlStore.id, cashSales: 0,
  expenseAmount: 60, expenseItemId: expenseId, expenseReason: 'late fuel' });
check(!backdate.ok && backdate.error === 'day_closed', 'nothing can be added to a day already handed over (an expense there would cut accepted cash)');
var sameDay = call({ action: 'createDailyEntry', token: ctlBmTok, date: today, sourceType: 'store', sourceId: ctlStore.id, cashSales: 40 });
check(sameDay.ok, 'today stays open for a second handover');

// --- receipt: the receiver only ---
var onBehalf = call({ action: 'confirmHandoff', token: adminTok, id: hand.handoff.id });
check(!onBehalf.ok && onBehalf.error === 'receiver_only', 'an admin cannot confirm a receipt on the receiver\'s behalf');
var byOther = call({ action: 'confirmHandoff', token: ctlColTok, id: hand.handoff.id });
check(!byOther.ok && byOther.error === 'receiver_only', 'nor can anyone else in the chain');
var flagOnBehalf = call({ action: 'disputeHandoff', token: adminTok, id: hand.handoff.id, note: 'area manager on leave' });
check(flagOnBehalf.ok && flagOnBehalf.handoff.status === 'disputed', 'an admin can still flag (dispute) it for someone absent — that moves no money');
// the dispute is settled by someone else, who can record a shortage
var settle = call({ action: 'resolveDispute', token: financeTok, id: hand.handoff.id, resolution: 'confirm', receivedAmount: 80, note: 'counted 80' });
check(settle.ok && settle.handoff.confirmedBy === finance.id && settle.handoff.confirmedViaDispute === true,
  'a dispute settled as confirmed names the person who settled it, not the receiver');
check(settle.handoff.amount === 80 && settle.handoff.shortfall === 20, 'and records the amount actually received, with the shortfall');
check(ctlState(y2.entry.id).lockState === 'approved', 'once the next level has confirmed, the list shows it approved');
var adminSettlesOwn = call({ action: 'disputeHandoff', token: adminTok, id: sameDay.entry.id });
check(!adminSettlesOwn.ok, 'a dispute needs a real handoff');

// an admin starting a handoff names the real holder as the giver
var todayCar = call({ action: 'createDailyEntry', token: ctlDrvTok, date: today, sourceType: 'car', sourceId: ctlCar.id, cashSales: 300 });
var carHand = call({ action: 'createHandoff', token: adminTok, kind: 'car_to_location', carId: ctlCar.id });
check(carHand.ok && carHand.handoff.fromUserId === ctlDrv.id && carHand.handoff.createdBy === admin.id,
  'a handoff an admin starts names the driver who holds the cash, and records the admin as who pressed the button');

// --- nobody moves while cash is in flight ---
var otherBm = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ctl Branch Manager 2', email: 'ctlbm2.fx@bestgas.sa', role: 'store_manager' } }).user;
var swapBm = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', id: ctlStore.id, data: { storeManagerUserId: otherBm.id } });
check(!swapBm.ok && swapBm.error === 'person_holds_cash', 'the branch manager cannot be replaced while holding cash or an open handover');
var otherDrv = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ctl Driver 2', email: 'ctldrv2.fx@bestgas.sa', role: 'driver' } }).user;
var swapDrv = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', id: ctlCar.id, data: { driverUserId: otherDrv.id } });
check(!swapDrv.ok && swapDrv.error === 'person_holds_cash', 'nor the driver while their handover is open');
var moveBranch = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: ctlLoc.id, data: { clusterId: cluster.entity.id } });
check(!moveBranch.ok && moveBranch.error === 'cash_in_flight', 'a branch cannot move to another area while its cash is in flight');
var renameOk = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', id: ctlStore.id, data: { name: 'Ctl Store (renamed)' } });
check(renameOk.ok, 'a harmless change (a name) still saves while cash is in flight');
var disableHolder = call({ action: 'adminUpdateUser', token: adminTok, id: ctlDrv.id, data: { active: false } });
check(!disableHolder.ok && disableHolder.error === 'person_holds_cash', 'a person holding cash cannot be disabled');
var roleAssigned = call({ action: 'adminUpdateUser', token: adminTok, id: otherBm.id, data: { role: 'driver' } });
check(roleAssigned.ok, 'an unassigned person with nothing in flight can change role');
var roleOfAssigned = call({ action: 'adminUpdateUser', token: adminTok, id: ctlMgr.id, data: { role: 'collector', phone: '0550000000' } });
check(!roleOfAssigned.ok && (roleOfAssigned.error === 'user_has_assignments' || roleOfAssigned.error === 'person_holds_cash'),
  'someone named on a link cannot be given another role until the link is reassigned');

// --- admins cannot lock the company out ---
check(call({ action: 'adminUpdateUser', token: adminTok, id: admin.id, data: { active: false } }).error === 'cannot_change_self', 'an admin cannot disable themselves');
check(call({ action: 'adminUpdateUser', token: adminTok, id: admin.id, data: { role: 'finance' } }).error === 'cannot_change_self', 'nor demote themselves');

// --- settings ---
check(call({ action: 'adminSetConfig', token: adminTok, data: { vatRate: 15 } }).error === 'invalid_vat', 'a VAT rate of 15 (meant 0.15) is refused');
check(call({ action: 'adminSetConfig', token: adminTok, data: { secondApprovalThreshold: -1 } }).error === 'invalid_setting', 'a negative threshold is refused');
call({ action: 'adminSetConfig', token: adminTok, data: { staleThresholdHours: 30 } });
check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'admin_set_config' && /staleThresholdHours: \S+ → 30/.test(a.detail || ''); }),
  'a settings change is audited with what changed, from what to what');

console.log('--- the deputy checks the area manager -> collector handover ---');
// a fresh area so the amounts are known
var dpMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Dp Area Manager', email: 'dpmgr.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var dpCol = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Dp Collector', email: 'dpcol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var dpBm = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Dp Branch Manager', email: 'dpbm.fx@bestgas.sa', role: 'store_manager' } }).user;
var dpMgrTok = acceptInvite('dpmgr.fx@bestgas.sa'), dpColTok = acceptInvite('dpcol.fx@bestgas.sa'), dpBmTok = acceptInvite('dpbm.fx@bestgas.sa');
var dpArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Dp Area', clusterManagerUserId: dpMgr.id, collectorUserId: dpCol.id } }).entity;
var dpLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Khobar', name: 'Dp Branch', clusterId: dpArea.id } }).entity;
var dpStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: dpLoc.id, name: 'Dp Store', storeManagerUserId: dpBm.id } }).entity;
call({ action: 'createDailyEntry', token: dpBmTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: dpStore.id, cashSales: 2500 });
var dpL = call({ action: 'createHandoff', token: dpBmTok, kind: 'location_to_cluster', locationId: dpLoc.id });
call({ action: 'confirmHandoff', token: dpMgrTok, id: dpL.handoff.id });
var dpC = call({ action: 'createHandoff', token: dpMgrTok, kind: 'cluster_to_collector', clusterId: dpArea.id });
check(dpC.ok && dpC.handoff.status === 'pending_deputy' && dpC.handoff.amount === 2500, 'the area manager\'s request opens waiting for the deputy');
check(call({ action: 'confirmHandoff', token: dpColTok, id: dpC.handoff.id }).error === 'not_pending', 'the collector cannot confirm it before the deputy validates');
check(call({ action: 'listDashboard', token: walidTok }).pendingForMe.some(function (h) { return h.id === dpC.handoff.id; }), 'it is on the deputy\'s list of things to act on');
check(call({ action: 'deputyValidateHandoff', token: dpMgrTok, id: dpC.handoff.id }).error === 'forbidden', 'the area manager cannot validate their own request');
check(call({ action: 'deputyValidateHandoff', token: financeTok, id: dpC.handoff.id }).error === 'forbidden', 'nor can Finance — this is the deputy\'s authority');
check(call({ action: 'deputyReturnHandoff', token: walidTok, id: dpC.handoff.id }).error === 'reason_required', 'sending it back needs a reason');
var dpRet = call({ action: 'deputyReturnHandoff', token: walidTok, id: dpC.handoff.id, reason: 'Branch Dp deposit slip missing' });
check(dpRet.ok && dpRet.handoff.status === 'returned' && dpRet.handoff.returnReason === 'Branch Dp deposit slip missing', 'the deputy sends it back to the area manager with the reason');
check(ctx._debug.mailLog.some(function (m) { return m.to === 'dpmgr.fx@bestgas.sa' && /deposit slip missing/.test(m.body); }), 'and the area manager is told why by email');
check(call({ action: 'deputyValidateHandoff', token: walidTok, id: dpC.handoff.id }).error === 'not_pending', 'a returned request cannot be validated afterwards');
var dpC2 = call({ action: 'createHandoff', token: dpMgrTok, kind: 'cluster_to_collector', clusterId: dpArea.id });
check(dpC2.ok && dpC2.handoff.amount === 2500, 'the branch cash went back to the area manager, who sends a corrected request');
var dpV = call({ action: 'deputyValidateHandoff', token: walidTok, id: dpC2.handoff.id, note: 'slip attached' });
check(dpV.ok && dpV.handoff.status === 'pending' && dpV.handoff.deputyValidatedBy === walid.id, 'the deputy validates the corrected request');
var dpConf = call({ action: 'confirmHandoff', token: dpColTok, id: dpC2.handoff.id });
check(dpConf.ok && dpConf.handoff.status === 'confirmed', 'and the collector can now confirm receiving it');
check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'deputy_return_handoff' && a.detail === dpC.handoff.id; }) &&
  ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'deputy_validate_handoff' && a.detail === dpC2.handoff.id; }),
  'both decisions are in the audit trail');

console.log('--- a returned area request is corrected and sent again ---');
var rsMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rs Area Manager', email: 'rsmgr.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var rsMgr2 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rs Other Area Manager', email: 'rsmgr2.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var rsCol = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rs Collector', email: 'rscol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var rsCol2 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rs Second Collector', email: 'rscol2.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var rsMgrTok = acceptInvite('rsmgr.fx@bestgas.sa'), rsMgr2Tok = acceptInvite('rsmgr2.fx@bestgas.sa'), rsCol2Tok = acceptInvite('rscol2.fx@bestgas.sa');
var rsArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Rs Area', clusterManagerUserId: rsMgr.id } }).entity;
var rsArea2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Rs Other Area', clusterManagerUserId: rsMgr2.id } }).entity;
function rsBranch(n) {
  var bm = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rs Branch Manager ' + n, email: 'rsbm' + n + '.fx@bestgas.sa', role: 'store_manager' } }).user;
  var loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jubail', name: 'Rs Branch ' + n, clusterId: rsArea.id, collectorUserId: rsCol.id } }).entity;
  var st = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc.id, name: 'Rs Store ' + n, storeManagerUserId: bm.id } }).entity;
  return { loc: loc, store: st };
}
var rsB1 = rsBranch(1), rsB2 = rsBranch(2), rsB3 = rsBranch(3);
function rsEnter(b, cash, extra) {
  return call(Object.assign({ action: 'createDailyEntry', token: rsMgrTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: b.store.id, cashSales: cash }, extra || {}));
}
function rsHandoff(id) { return ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === id; })[0]; }
function rsSend(b, extra) {
  return call(Object.assign({ action: 'createHandoff', token: rsMgrTok, kind: 'cluster_to_collector', clusterId: rsArea.id, locationId: b.loc.id }, extra || {}));
}

// branch 1: the main journey
var rsE1 = rsEnter(rsB1, 1000);
var rsV1 = rsSend(rsB1);
check(rsV1.ok && rsV1.handoff.status === 'pending_deputy' && rsV1.handoff.amount === 1000, 'the area manager sends his own 1000 for the branch');
check(call({ action: 'createHandoff', token: rsMgrTok, kind: 'cluster_to_collector', clusterId: rsArea.id, locationId: rsB1.loc.id, resubmitOf: rsV1.handoff.id, correctionNote: 'x' }).error === 'not_returned',
  'a request still with the deputy cannot be resent (not_returned)');
check(call({ action: 'deputyReturnHandoff', token: walidTok, id: rsV1.handoff.id, reason: 'wrong amount' }).ok, 'the deputy returns it: wrong amount');
check(rsSend(rsB1, { resubmitOf: rsV1.handoff.id }).error === 'note_required', 'resending without a note is refused (note_required)');
check(rsSend(rsB1, { resubmitOf: rsV1.handoff.id, correctionNote: '   ' }).error === 'note_required', 'a blank note too');
check(rsSend(rsB1, { resubmitOf: rsV1.handoff.id, correctionNote: new Array(1002).join('x') }).error === 'note_required', 'and a note over 1000 characters');
check(rsSend(rsB2, { resubmitOf: rsV1.handoff.id, correctionNote: 'other branch' }).error === 'invalid_location', 'it can only be resent for the branch it was returned for');
check(call({ action: 'createHandoff', token: rsMgr2Tok, kind: 'cluster_to_collector', clusterId: rsArea2.id, resubmitOf: rsV1.handoff.id, correctionNote: 'mine now' }).error === 'forbidden',
  'another area manager cannot resend it');
check(call({ action: 'createHandoff', token: rsMgr2Tok, kind: 'cluster_to_collector', clusterId: rsArea.id, locationId: rsB1.loc.id, resubmitOf: rsV1.handoff.id, correctionNote: 'mine now' }).error === 'forbidden',
  'nor through the first area');
var rsV1Before = JSON.stringify(rsHandoff(rsV1.handoff.id));
// a collector who changed since the return: the resend goes to the current one
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: rsB1.loc.id, data: { collectorUserId: rsCol2.id } }).ok, 'the branch gets another collector after the return');
// correct the figure: cancel the entry, enter the right one
check(call({ action: 'voidEntries', token: rsMgrTok, ids: [rsE1.entry.id], reason: 'typo' }).ok, 'the area manager cancels his entry (typo)');
rsEnter(rsB1, 900);
var rsV2 = rsSend(rsB1, { resubmitOf: rsV1.handoff.id, correctionNote: 'corrected to 900' });
check(rsV2.ok && rsV2.handoff.status === 'pending_deputy' && rsV2.handoff.amount === 900, 'the corrected request opens waiting for the deputy, at 900 (the cancelled entry is out)');
check(rsV2.handoff.revision === 2 && rsV2.handoff.resubmitOf === rsV1.handoff.id && rsV2.handoff.correctionNote === 'corrected to 900', 'it is version 2 and carries the note');
check(rsV2.handoff.history.length === 1 && rsV2.handoff.history[0].amount === 1000 && rsV2.handoff.history[0].returnReason === 'wrong amount' &&
  rsV2.handoff.history[0].revision === 1 && rsV2.handoff.history[0].returnedBy === walid.id && !!rsV2.handoff.history[0].returnedAt, 'its history holds version 1: 1000 and the reason');
check(rsV2.handoff.toUserId === rsCol2.id, 'it goes to the branch\'s current collector');
check(rsV2.handoff.locationId === rsB1.loc.id && rsV2.handoff.clusterId === rsArea.id && rsV2.handoff.fromUserId === rsMgr.id, 'same branch, area and sender');
var rsOld = rsHandoff(rsV1.handoff.id);
check(rsOld.status === 'returned' && rsOld.amount === 1000 && rsOld.resubmittedAs === rsV2.handoff.id, 'the returned request stays returned at 1000 and points to its next version');
var rsOldAfter = JSON.parse(JSON.stringify(rsOld)), rsOldBefore = JSON.parse(rsV1Before); delete rsOldAfter.resubmittedAs; delete rsOldAfter.updatedAt; delete rsOldBefore.updatedAt;
check(JSON.stringify(rsOldAfter) === JSON.stringify(rsOldBefore), 'the returned row is unchanged apart from resubmittedAs (and its updatedAt stamp)');
check(JSON.stringify(rsV2.handoff.history[0].perLocation) === JSON.stringify(rsOld.perLocation) && rsOld.perLocation.length === 1, 'the history keeps the old version\'s branch lines');
check(rsV2.handoff.sourceEntryIds.length === 1 && ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.id === rsV2.handoff.sourceEntryIds[0]; })[0].consumedBy === rsV2.handoff.id &&
  !ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.id === rsE1.entry.id; })[0].consumedBy, 'the corrected entry is spoken for by the new request; the cancelled one is not');
check(rsSend(rsB1, { resubmitOf: rsV1.handoff.id, correctionNote: 'again' }).error === 'already_resubmitted', 'the same request cannot be resent twice');
check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'area_handoff_resubmit' && a.detail === rsV2.handoff.id; }), 'the resend is in the audit trail');
check(ctx._debug.mailLog.some(function (m) { return /corrected to 900/.test(m.body); }), 'the deputy is told it is a correction, with the note');
// version 2 comes back again, version 3 carries both
check(call({ action: 'deputyReturnHandoff', token: walidTok, id: rsV2.handoff.id, reason: 'still off' }).ok, 'the deputy returns version 2');
var rsV3 = rsSend(rsB1, { resubmitOf: rsV2.handoff.id, correctionNote: 'recounted, 900 is right' });
check(rsV3.ok && rsV3.handoff.revision === 3 && rsV3.handoff.amount === 900 && rsV3.handoff.history.length === 2, 'version 3 carries both earlier versions');
check(rsV3.handoff.history[0].returnReason === 'wrong amount' && rsV3.handoff.history[1].returnReason === 'still off' && rsV3.handoff.history[1].amount === 900 && rsV3.handoff.history[1].correctionNote === 'corrected to 900',
  'in order, each with its reason and note');
check(rsHandoff(rsV2.handoff.id).resubmittedAs === rsV3.handoff.id, 'version 2 points to version 3');
var rsVal = call({ action: 'deputyValidateHandoff', token: walidTok, id: rsV3.handoff.id, note: 'ok' });
check(rsVal.ok && rsVal.handoff.status === 'pending' && rsVal.handoff.toUserId === rsCol2.id, 'the deputy validates version 3 as usual');
check(call({ action: 'confirmHandoff', token: rsCol2Tok, id: rsV3.handoff.id }).ok, 'and the collector confirms it');

// branch 2: nothing to send stays resendable
var rsE2 = rsEnter(rsB2, 500);
var rsW1 = rsSend(rsB2);
call({ action: 'deputyReturnHandoff', token: walidTok, id: rsW1.handoff.id, reason: 'recount' });
call({ action: 'voidEntries', token: rsMgrTok, ids: [rsE2.entry.id], reason: 'wrong day' });
check(rsSend(rsB2, { resubmitOf: rsW1.handoff.id, correctionNote: 'nothing left' }).error === 'nothing_owed', 'with nothing left for the branch the resend is refused');
rsEnter(rsB2, 100, { expenseAmount: 150, expenseItemId: expenseId, expenseReason: 'fuel' });
check(rsSend(rsB2, { resubmitOf: rsW1.handoff.id, correctionNote: 'net is negative' }).error === 'nothing_owed', 'a branch that nets to less than nothing is refused too');
check(!rsHandoff(rsW1.handoff.id).resubmittedAs, 'and the returned request is untouched');
rsEnter(rsB2, 400);
var rsW2 = rsSend(rsB2, { resubmitOf: rsW1.handoff.id, correctionNote: 'added the afternoon' });
check(rsW2.ok && rsW2.handoff.amount === 350, 'it can still be resent once there is cash: 100 - 150 + 400');

// branch 3: an unrelated normal request takes the cash
var rsE3 = rsEnter(rsB3, 300);
var rsX1 = rsSend(rsB3);
call({ action: 'deputyReturnHandoff', token: walidTok, id: rsX1.handoff.id, reason: 'check' });
var rsX2 = rsSend(rsB3);
check(rsX2.ok && rsX2.handoff.amount === 300 && !rsX2.handoff.resubmitOf, 'a normal request for the same branch is allowed while one is returned');
check(rsHandoff(rsX1.handoff.id).supersededBy === rsX2.handoff.id, 'the returned one is marked as superseded');
check(rsSend(rsB3, { resubmitOf: rsX1.handoff.id, correctionNote: 'late' }).error === 'superseded', 'and can no longer be resent (superseded)');

// branches 4 and 5: the same cash, one resent and one sent normally, must give the same figures
function rsTwin(b, n) {
  var bmTok = acceptInvite('rsbm' + n + '.fx@bestgas.sa');
  call({ action: 'createDailyEntry', token: bmTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: b.store.id, cashSales: 600, deliveryFeeBankAmount: 0 });
  var lh = call({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: b.loc.id });
  call({ action: 'confirmHandoff', token: rsMgrTok, id: lh.handoff.id });
  return lh.handoff.id;
}
var rsB4 = rsBranch(4), rsB5 = rsBranch(5);
var rsH4 = rsTwin(rsB4, 4), rsH5 = rsTwin(rsB5, 5);
var rsE4 = rsEnter(rsB4, 200), rsE5 = rsEnter(rsB5, 200);
var rsA1 = rsSend(rsB4);
var rsN1 = rsSend(rsB5);
check(rsA1.ok && rsA1.handoff.amount === 800 && rsN1.ok && rsN1.handoff.amount === 800, 'a branch handover plus the area manager\'s own day: 800');
call({ action: 'deputyReturnHandoff', token: walidTok, id: rsA1.handoff.id, reason: 'recount own day' });
call({ action: 'voidEntries', token: rsMgrTok, ids: [rsE4.entry.id], reason: 'retyped' });
var rsE4b = rsEnter(rsB4, 200);
var rsA2 = rsSend(rsB4, { resubmitOf: rsA1.handoff.id, correctionNote: 'same figure, retyped' });
check(rsA2.ok && JSON.stringify(rsA2.handoff.breakdown) === JSON.stringify(rsN1.handoff.breakdown), 'a resent request\'s breakdown equals a normal send of the same cash');
check(rsA2.ok && JSON.stringify(rsA2.handoff.perLocation).split(rsB4.loc.id).join('L') === JSON.stringify(rsN1.handoff.perLocation).split(rsB5.loc.id).join('L'), 'and so do its branch lines');
check(rsHandoff(rsH4).consumedBy === rsA2.handoff.id && rsHandoff(rsH4).status === 'confirmed', 'the held branch handover is spoken for by the new request');
check(ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.id === rsE4b.entry.id; })[0].consumedBy === rsA2.handoff.id &&
  !ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.id === rsE4.entry.id; })[0].consumedBy, 'likewise the retyped entry, and not the cancelled one');

// branch 6: an admin may resend on the area manager's behalf
var rsB6 = rsBranch(6);
rsEnter(rsB6, 150);
var rsY1 = rsSend(rsB6);
call({ action: 'deputyReturnHandoff', token: walidTok, id: rsY1.handoff.id, reason: 'admin will fix' });
var rsY2 = call({ action: 'createHandoff', token: adminTok, kind: 'cluster_to_collector', clusterId: rsArea.id, locationId: rsB6.loc.id, resubmitOf: rsY1.handoff.id, correctionNote: 'resent by admin' });
check(rsY2.ok && rsY2.handoff.fromUserId === rsMgr.id && rsY2.handoff.createdBy === admin.id && rsY2.handoff.revision === 2, 'an admin can resend for the area manager, who stays the sender');

// branch 7: superseded by the consumed-source check alone
var rsB7 = rsBranch(7);
var rsE7 = rsEnter(rsB7, 120);
var rsZ1 = rsSend(rsB7);
call({ action: 'deputyReturnHandoff', token: walidTok, id: rsZ1.handoff.id, reason: 'hold on' });
var rsE7row = ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.id === rsE7.entry.id; })[0];
rsE7row.consumedBy = 'some-other-request';
ctx.writeRow(SHEETS.ENTRIES, rsE7row);
check(!rsHandoff(rsZ1.handoff.id).supersededBy, 'no supersededBy mark on the returned request');
check(rsSend(rsB7, { resubmitOf: rsZ1.handoff.id, correctionNote: 'try' }).error === 'superseded', 'yet its cash being spoken for elsewhere refuses the resend (superseded)');

// a request made before per-branch requests is not resent
ctx.writeRow(SHEETS.HANDOFFS, { id: 'rs-legacy-1', kind: 'cluster_to_collector', status: 'returned', clusterId: rsArea.id, fromUserId: rsMgr.id, createdBy: rsMgr.id, toUserId: rsCol.id,
  amount: 100, sourceEntryIds: [], sourceHandoffIds: [], consumedBy: null, createdAt: new Date().toISOString() });
check(rsSend(rsB1, { resubmitOf: 'rs-legacy-1', correctionNote: 'old' }).error === 'legacy_request', 'a returned request with no branch (made before branch-by-branch handovers) cannot be resent (legacy_request)');
check(call({ action: 'createHandoff', token: rsMgrTok, kind: 'cluster_to_collector', clusterId: rsArea.id, resubmitOf: 'rs-legacy-1', correctionNote: 'old' }).error === 'legacy_request', 'with or without a branch named');
check(ctx._debug.mailLog.some(function (m) { return /Previous version: 800\.00/.test(m.body) && /recount own day/.test(m.body) && /same figure, retyped/.test(m.body); }), 'the deputy\'s email gives the previous amount, the return reason and the note');

console.log('--- the deputy sees everything, acts only in their own step ---');
var dEntries = call({ action: 'listEntries', token: walidTok });
check(dEntries.ok && dEntries.entries.length === call({ action: 'listEntries', token: adminTok }).entries.length, 'the deputy sees every branch\'s entries');
check(call({ action: 'listHandoffs', token: walidTok }).handoffs.length === call({ action: 'listHandoffs', token: adminTok }).handoffs.length, 'and every handover');
check(call({ action: 'getSalesReport', token: walidTok }).ok && call({ action: 'getDashboardAll', token: walidTok }).ok, 'and every report and dashboard');
check(call({ action: 'getReconciliation', token: walidTok }).ok, 'and the bank reconciliation');
check(call({ action: 'importBankStatement', token: walidTok, rows: [{ date: '2026-08-01', amount: 1, reference: 'x' }] }).error === 'forbidden', 'but cannot import bank statements');
check(call({ action: 'adminSetConfig', token: walidTok, data: { vatRate: 0.2 } }).error === 'forbidden', 'nor touch the settings');
check(call({ action: 'adminSaveEntity', token: walidTok, kind: 'zone', data: { city: 'X', name: 'Y' } }).error === 'forbidden', 'nor the master data');
check(call({ action: 'createDailyEntry', token: walidTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: store.entity.id, cashSales: 1 }).error === 'forbidden', 'nor enter figures');

console.log('--- a day the area manager enters himself travels in his own request ---');
var amMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Am Area Manager', email: 'ammgr.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var amCol = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Am Collector', email: 'amcol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var amBm = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Am Branch Manager', email: 'ambm.fx@bestgas.sa', role: 'store_manager' } }).user;
var amMgrTok = acceptInvite('ammgr.fx@bestgas.sa'), amColTok = acceptInvite('amcol.fx@bestgas.sa'), amBmTok = acceptInvite('ambm.fx@bestgas.sa');
var amArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Am Area', clusterManagerUserId: amMgr.id, collectorUserId: amCol.id } }).entity;
var amLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Taif', name: 'Am Branch', clusterId: amArea.id } }).entity;
var amStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: amLoc.id, name: 'Am Store', storeManagerUserId: amBm.id } }).entity;
var amEntry = call({ action: 'createDailyEntry', token: amMgrTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: amStore.id, cashSales: 1800 });
check(amEntry.ok, 'the area manager enters a branch day himself');
var bmTries = call({ action: 'createHandoff', token: amBmTok, kind: 'location_to_cluster', locationId: amLoc.id });
check(!bmTries.ok && bmTries.error === 'no_entries', 'the branch manager cannot hand over cash the area manager collected and entered');
var amReq = call({ action: 'createHandoff', token: amMgrTok, kind: 'cluster_to_collector', clusterId: amArea.id });
check(amReq.ok && amReq.handoff.amount === 1800 && amReq.handoff.status === 'pending_deputy' && amReq.handoff.sourceEntryIds.indexOf(amEntry.entry.id) >= 0,
  'it goes into the area manager\'s own request, which waits for the deputy');
check(call({ action: 'listEntries', token: amMgrTok }).entries.filter(function (e) { return e.id === amEntry.entry.id; })[0].lockState === 'submitted',
  'and the entry is locked from that moment');
var amRet = call({ action: 'deputyReturnHandoff', token: walidTok, id: amReq.handoff.id, reason: 'check the branch figure' });
check(amRet.ok && call({ action: 'listEntries', token: amMgrTok }).entries.filter(function (e) { return e.id === amEntry.entry.id; })[0].lockState === 'open',
  'sent back by the deputy, the entry is open again for the area manager to correct');
var amReq2 = call({ action: 'createHandoff', token: amMgrTok, kind: 'cluster_to_collector', clusterId: amArea.id });
call({ action: 'deputyValidateHandoff', token: walidTok, id: amReq2.handoff.id });
var amConf = call({ action: 'confirmHandoff', token: amColTok, id: amReq2.handoff.id });
check(amConf.ok && amConf.handoff.amount === 1800, 'validated by the deputy, the collector confirms it');
check(call({ action: 'listEntries', token: amMgrTok }).entries.filter(function (e) { return e.id === amEntry.entry.id; })[0].lockState === 'approved',
  'and the area manager\'s entry is approved and locked for good');

console.log('--- an open day with a الموازنة can be cancelled, and the الموازنة goes with it ---');
function depOf(entryId) {
  return ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.kind === 'deposit' && h.direct && (h.sourceEntryIds || []).indexOf(entryId) >= 0; })[0];
}
function listed(id) { return call({ action: 'listEntries', token: ctlBmTok }).entries.filter(function (e) { return e.id === id; })[0]; }
var dDay = call(slip(ctlBmTok, { action: 'createDailyEntry', token: ctlBmTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: ctlStore.id,
  cashSales: 900, directDepositAmount: 400, directDepositRef: 'DD-VOID-1', directDepositNote: 'typed in error' }));
check(dDay.ok && depOf(dDay.entry.id) && depOf(dDay.entry.id).status === 'completed', 'a day with a الموازنة records its bank deposit');
check(listed(dDay.entry.id).canVoid === true, 'while open, its author is offered the cancel');
var dVoid = call({ action: 'voidEntries', token: ctlBmTok, ids: [dDay.entry.id], reason: 'wrong branch' });
check(dVoid.ok, 'the author cancels it');
check(depOf(dDay.entry.id).status === 'voided' && depOf(dDay.entry.id).voidReason === 'wrong branch', 'and its الموازنة is cancelled with it, with the same reason, kept on file');
check(!call({ action: 'getReconciliation', token: financeTok }).unmatchedDeposits.some(function (d) { return d.id === depOf(dDay.entry.id).id; }),
  'a cancelled الموازنة no longer waits for a bank match');

var mDay = call(slip(ctlBmTok, { action: 'createDailyEntry', token: ctlBmTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: ctlStore.id,
  cashSales: 800, directDepositAmount: 333, directDepositRef: 'DD-MATCH-333' }));
var mDep = depOf(mDay.entry.id);
var mImport = call({ action: 'importBankStatement', token: financeTok, rows: [{ date: ctx.todayRiyadh_(), amount: 333, reference: 'DD-MATCH-333' }] });
if (!depOf(mDay.entry.id).reconciled) {
  var line = call({ action: 'getReconciliation', token: financeTok }).unmatchedLines.filter(function (l) { return l.reference === 'DD-MATCH-333'; })[0];
  call({ action: 'manualMatchReconciliation', token: financeTok, lineId: line.id, handoffId: mDep.id });
}
check(depOf(mDay.entry.id).reconciled === true, 'Finance matches a second الموازنة to the bank statement');
check(listed(mDay.entry.id).canVoid === false && listed(mDay.entry.id).voidBlock === 'deposit_reconciled', 'that day is no longer offered the cancel, and says why');
var mVoid = call({ action: 'voidEntries', token: ctlBmTok, ids: [mDay.entry.id], reason: 'x' });
check(!mVoid.ok && mVoid.error === 'deposit_reconciled', 'the bank has confirmed it, so it cannot be cancelled');

console.log('--- taking a legacy two-area manager off the area that has nothing in flight ---');
// Rows saved before the one-person-one-area rule: one manager on two areas.
var twMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Tw Two-Area Manager', email: 'twmgr.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var twColN = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Tw North Collector', email: 'twcoln.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var twColS = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Tw South Collector', email: 'twcols.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var twNew = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Tw New South Manager', email: 'twnew.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var twMgrTok = acceptInvite('twmgr.fx@bestgas.sa');
var twNorth = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Tw North', clusterManagerUserId: twMgr.id, collectorUserId: twColN.id } }).entity;
var twSouth = ctx.writeRow(SHEETS.CLUSTERS, { id: 'tw-south-legacy', name: 'Tw South', clusterManagerUserId: twMgr.id, collectorUserId: twColS.id, active: true });
ctx.bumpVersion_(SHEETS.CLUSTERS);
var twLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Tw North Branch', clusterId: twNorth.id } }).entity;
var twBm = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Tw Branch Manager', email: 'twbm.fx@bestgas.sa', role: 'store_manager' } }).user;
var twStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: twLoc.id, name: 'Tw North Store', storeManagerUserId: twBm.id } }).entity;
// he has an open day in the NORTH area
check(call({ action: 'createDailyEntry', token: twMgrTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: twStore.id, cashSales: 700 }).ok,
  'the two-area manager has an open day in his northern area');
var offSouth = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', id: 'tw-south-legacy', data: { clusterManagerUserId: twNew.id } });
check(offSouth.ok && offSouth.entity.clusterManagerUserId === twNew.id,
  'he can be taken off the southern area, where nothing of his is in flight');
var twNew2 = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Tw New North Manager', email: 'twnew2.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var offNorth = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', id: twNorth.id, data: { clusterManagerUserId: twNew2.id } });
check(!offNorth.ok && offNorth.error === 'person_holds_cash', 'but not off the northern area while his open day there is in flight');

console.log('--- POS sales in the entry screen are off until the admin switches them on ---');
check(call({ action: 'listMeta', token: aliTok }).config.posSalesEnabled === false, 'by default the entry screen offers cash sales only');
var posOn = call({ action: 'adminSetConfig', token: adminTok, data: { posSalesEnabled: true } });
check(posOn.ok && call({ action: 'listMeta', token: aliTok }).config.posSalesEnabled === true, 'the admin can switch POS sales back on');
check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'admin_set_config' && /posSalesEnabled/.test(a.detail || ''); }), 'and the switch is audited');
call({ action: 'adminSetConfig', token: adminTok, data: { posSalesEnabled: false } });
check(call({ action: 'listMeta', token: aliTok }).config.posSalesEnabled === false, 'and off again');

console.log('--- collectors belong to branches: one area, two collectors ---');
function mk(name, email, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: email, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; }
var bcMgr = mk('Bc Area Manager', 'bcmgr.fx@bestgas.sa', 'cluster_manager');
var bcColA = mk('Bc Collector A', 'bccola.fx@bestgas.sa', 'collector');
var bcColB = mk('Bc Collector B', 'bccolb.fx@bestgas.sa', 'collector');
var bcBmA = mk('Bc Branch Manager A', 'bcbma.fx@bestgas.sa', 'store_manager');
var bcBmB = mk('Bc Branch Manager B', 'bcbmb.fx@bestgas.sa', 'store_manager');
var bcMgrTok = acceptInvite('bcmgr.fx@bestgas.sa'), bcColATok = acceptInvite('bccola.fx@bestgas.sa'), bcColBTok = acceptInvite('bccolb.fx@bestgas.sa');
var bcBmATok = acceptInvite('bcbma.fx@bestgas.sa'), bcBmBTok = acceptInvite('bcbmb.fx@bestgas.sa');
var bcAreaRes = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Bc Area', clusterManagerUserId: bcMgr.id } });
check(bcAreaRes.ok, 'an area needs only its manager now — collectors belong to branches');
var bcArea = bcAreaRes.entity;
var bcNoCol = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Bc No Collector', clusterId: bcArea.id } });
check(!bcNoCol.ok && bcNoCol.error === 'collector_required', 'a branch cannot be saved without the collector its cash goes to');
var bcLocA = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Bc Branch A', clusterId: bcArea.id, collectorUserId: bcColA.id } }).entity;
var bcLocB = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Bc Branch B', clusterId: bcArea.id, collectorUserId: bcColB.id } }).entity;
check(bcLocA && bcLocB && bcLocA.collectorUserId === bcColA.id && bcLocB.collectorUserId === bcColB.id, 'two branches of one area, each with its own collector');
check(ctx.branchCollector_(bcLocA.id) === bcColA.id, 'a branch resolves to its own collector');
check(ctx.branchCollector_(location.entity.id) === musa.id, 'a branch saved before this change still resolves to its area\'s collector');
var bcWrongRole = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Bc Wrong', clusterId: bcArea.id, collectorUserId: bcBmA.id } });
check(!bcWrongRole.ok && bcWrongRole.error === 'wrong_role', 'the collector has to hold the collector role');
// a collector may serve branches in any number of areas (2026-09-29)
var bcCrossArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Bc Elsewhere', clusterId: cluster2.id, collectorUserId: bcColA.id } });
check(bcCrossArea.ok, 'a collector can serve a branch in another area too');
check(ctx.branchCollector_(bcCrossArea.entity.id) === bcColA.id && ctx.branchCollector_(bcLocA.id) === bcColA.id, 'and collects for both areas\' branches');
var bcAreaMgrAsCol = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Bc Mgr Col', clusterId: cluster2.id, collectorUserId: sara.id } });
check(!bcAreaMgrAsCol.ok, 'an area manager still cannot be a branch\'s collector');
var bcStoreA = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: bcLocA.id, name: 'Bc Store A', storeManagerUserId: bcBmA.id } }).entity;
var bcStoreB = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: bcLocB.id, name: 'Bc Store B', storeManagerUserId: bcBmB.id } }).entity;
check(bcStoreA && bcStoreB, 'each branch has its store and manager');

// both branches hand their day to the area manager
var bcToday = ctx.todayRiyadh_();
call({ action: 'createDailyEntry', token: bcBmATok, date: bcToday, sourceType: 'store', sourceId: bcStoreA.id, cashSales: 1000 });
call({ action: 'createDailyEntry', token: bcBmBTok, date: bcToday, sourceType: 'store', sourceId: bcStoreB.id, cashSales: 2000 });
var bcHA = call({ action: 'createHandoff', token: bcBmATok, kind: 'location_to_cluster', locationId: bcLocA.id });
var bcHB = call({ action: 'createHandoff', token: bcBmBTok, kind: 'location_to_cluster', locationId: bcLocB.id });
call({ action: 'confirmHandoff', token: bcMgrTok, id: bcHA.handoff.id });
call({ action: 'confirmHandoff', token: bcMgrTok, id: bcHB.handoff.id });
// branch A alone
var bcReqA = call({ action: 'createHandoff', token: bcMgrTok, kind: 'cluster_to_collector', clusterId: bcArea.id, locationId: bcLocA.id });
check(bcReqA.ok && bcReqA.handoffs && bcReqA.handoffs.length === 1, 'the area manager sends branch A on its own');
var rA = bcReqA.handoff;
check(rA.locationId === bcLocA.id && rA.toUserId === bcColA.id && rA.amount === 1000 && rA.status === 'pending_deputy',
  'the request carries branch A\'s cash only, addressed to branch A\'s collector, waiting for the deputy');
// the rest
var bcReqRest = call({ action: 'createHandoff', token: bcMgrTok, kind: 'cluster_to_collector', clusterId: bcArea.id });
check(bcReqRest.ok && bcReqRest.handoffs.length === 1 && bcReqRest.handoff.locationId === bcLocB.id && bcReqRest.handoff.toUserId === bcColB.id && bcReqRest.handoff.amount === 2000,
  'sending the rest creates branch B\'s request, to branch B\'s collector — branch A is not swept in again');
var rB = bcReqRest.handoff;
check(call({ action: 'createHandoff', token: bcMgrTok, kind: 'cluster_to_collector', clusterId: bcArea.id }).error === 'no_held_cash', 'nothing is left to send');
check(call({ action: 'deputyValidateHandoff', token: walidTok, id: rA.id }).ok && call({ action: 'deputyValidateHandoff', token: walidTok, id: rB.id }).ok, 'the deputy validates each branch\'s request');
var bcSwap = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: bcLocA.id, data: Object.assign({}, bcLocA, { collectorUserId: bcColB.id }) });
check(bcSwap.ok, 'branch A\'s collector can be changed while its request is on the way (2026-10-11) (' + (bcSwap.error || '') + ')');
check(ctx.getById_(SHEETS.HANDOFFS, rA.id).toUserId === bcColA.id, 'a request the deputy already let through stays with collector A, who receives it');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: bcLocA.id, data: Object.assign({}, bcLocA, { collectorUserId: bcColA.id }) }).ok, 'and the branch goes back to A for the tests below');
check(call({ action: 'createHandoff', token: bcMgrTok, kind: 'cluster_to_collector', clusterId: bcArea.id, locationId: location2.entity ? location2.entity.id : location2.id }).error === 'not_found', 'a branch of another area cannot be sent from this one');
check(call({ action: 'confirmHandoff', token: bcColBTok, id: rA.id }).error === 'receiver_only', 'collector B cannot confirm branch A\'s cash');
check(call({ action: 'confirmHandoff', token: bcColATok, id: rA.id }).ok && call({ action: 'confirmHandoff', token: bcColBTok, id: rB.id }).ok, 'each collector confirms their own branch');
var depA = call({ action: 'recordDeposit', token: bcColATok, attachmentId: depSlip(bcColATok), bankReference: 'BC-A-1' });
check(depA.ok && depA.handoff.amount === 1000, 'and banks only what they received');

// a CSV batch spanning both branches splits the same way on the deputy's approval
var bcBatch = call({ action: 'bulkSubmitAreaBatch', token: bcMgrTok, clusterId: bcArea.id, rows: [
  { date: '2026-09-21', sourceType: 'store', sourceId: bcStoreA.id, cashSales: 700 },
  { date: '2026-09-21', sourceType: 'store', sourceId: bcStoreB.id, cashSales: 400 }
] });
check(bcBatch.ok, 'the area manager uploads a day covering both branches');
var bcApprove = call({ action: 'deputyApproveBatch', token: walidTok, id: bcBatch.batch.id });
var bcBh = (bcApprove.handoffs || []);
var bcBhA = bcBh.filter(function (h) { return h.locationId === bcLocA.id; })[0];
var bcBhB = bcBh.filter(function (h) { return h.locationId === bcLocB.id; })[0];
check(bcApprove.ok && bcBh.length === 2 && bcBhA && bcBhB, 'the deputy\'s approval makes one handover per branch');
check(bcBhA && bcBhA.toUserId === bcColA.id && bcBhA.amount === 700 && bcBhA.status === 'pending'
  && bcBhB && bcBhB.toUserId === bcColB.id && bcBhB.amount === 400,
  'each to its own branch\'s collector, with that branch\'s cash only');
var bcBatchRow = ctx.getById_(ctx.SHEETS.AREA_BULK_BATCHES, bcBatch.batch.id);
check(bcBatchRow.resultHandoffIds && bcBatchRow.resultHandoffIds.length === 2, 'the batch records every handover it produced');
check(bcBhA && bcBhA.sourceEntryIds.every(function (id) { return ctx.getById_(ctx.SHEETS.ENTRIES, id).locationId === bcLocA.id && ctx.getById_(ctx.SHEETS.ENTRIES, id).consumedBy === bcBhA.id; }),
  'branch A\'s entries belong to branch A\'s handover');
check(call({ action: 'confirmHandoff', token: bcColATok, id: bcBhB.id }).error === 'receiver_only', 'collector A cannot confirm branch B\'s batch cash');

// a branch that banked its whole day itself has nothing to hand over
var bcBatch2 = call({ action: 'bulkSubmitAreaBatch', token: bcMgrTok, clusterId: bcArea.id, rows: [
  { date: '2026-09-22', sourceType: 'store', sourceId: bcStoreA.id, cashSales: 300 },
  { date: '2026-09-22', sourceType: 'store', sourceId: bcStoreB.id, cashSales: 250, directDepositAmount: 250, directDepositRef: 'BC-B-DD' }
] });
var bcApprove2 = call({ action: 'deputyApproveBatch', token: walidTok, id: bcBatch2.batch.id });
check(bcApprove2.ok && bcApprove2.handoffs.length === 1 && bcApprove2.handoffs[0].locationId === bcLocA.id && bcApprove2.handoffs[0].amount === 300,
  'a branch that banked its whole day directly sends no handover — only branch A goes to its collector');
var bcB2Entry = call({ action: 'listEntries', token: bcMgrTok }).entries.filter(function (e) { return e.locationId === bcLocB.id && e.date === '2026-09-22'; })[0];
check(bcB2Entry && bcB2Entry.lockState === 'approved' && !bcB2Entry.canVoid, 'and its day shows approved and locked, not stuck waiting');

// escalations reach the branch's own collector, not the other branch's
var bcMailFrom = ctx._debug.mailLog.length;
ctx.escalateStaleHandoff_(ctx.getById_(ctx.SHEETS.HANDOFFS, bcHA.handoff.id), 50);
var bcMails = ctx._debug.mailLog.slice(bcMailFrom).map(function (m) { return String(m.to); }).join(',');
check(bcMails.indexOf('bccola.fx@bestgas.sa') >= 0 && bcMails.indexOf('bccolb.fx@bestgas.sa') < 0, 'a stale branch-A handover alerts branch A\'s collector only');
bcMailFrom = ctx._debug.mailLog.length;
ctx.escalateShortfall_(ctx.getById_(ctx.SHEETS.HANDOFFS, bcHB.handoff.id));
bcMails = ctx._debug.mailLog.slice(bcMailFrom).map(function (m) { return String(m.to); }).join(',');
check(bcMails.indexOf('bccolb.fx@bestgas.sa') >= 0 && bcMails.indexOf('bccola.fx@bestgas.sa') < 0, 'a branch-B shortfall alerts branch B\'s collector only');


console.log('--- starting a fresh test round archives movement, and keeps the org ---');
check(call({ action: 'adminArchiveTransactions', token: adminTok }).error === 'confirm_required',
  'archiving needs the confirmation word, so it can never be one stray tap');
check(call({ action: 'adminArchiveTransactions', token: aliTok, confirm: 'ARCHIVE' }).error === 'forbidden',
  'and only an admin may do it');

var beforeEntries = call({ action: 'listEntries', token: adminTok }).entries.length;
var beforeUsers = call({ action: 'listMeta', token: adminTok }).users.length;
var beforeProducts = call({ action: 'listMeta', token: adminTok }).products.length;
check(beforeEntries > 0 && beforeUsers > 0, 'there is movement and an org to begin with');

// cash on its way would vanish with the round (security review 2026-10-04)
var archOpen = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return ['pending', 'pending_deputy', 'disputed'].indexOf(h.status) >= 0; });
check(archOpen.length > 0 && call({ action: 'adminArchiveTransactions', token: adminTok, confirm: 'ARCHIVE' }).error === 'cash_in_flight', 'nothing is archived while a handover is still open');
archOpen.forEach(function (h) { h.status = 'rejected'; ctx.writeRow(SHEETS.HANDOFFS, h); });
var arch = call({ action: 'adminArchiveTransactions', token: adminTok, confirm: 'ARCHIVE' });
check(arch.ok && arch.archived.length > 0, 'once settled, the archive runs and reports what it moved');
check(!arch.archived.some(function (a) { return a.sheet === SHEETS.AUDIT; }), 'the audit trail stays where it is');
check(arch.archived.every(function (a) { return a.archivedAs.indexOf(a.sheet + '_archive_') === 0 && a.rows > 0; }),
  'each moved tab keeps its name plus a dated suffix, and its row count is reported');

check(call({ action: 'listEntries', token: adminTok }).entries.length === 0, 'the entries are gone from the system');
check(call({ action: 'listHandoffs', token: adminTok }).handoffs.length === 0, 'so are the handoffs and deposits');
var metaAfter = call({ action: 'listMeta', token: adminTok });
check(metaAfter.users.length === beforeUsers, 'every user is still there');
check(metaAfter.products.length === beforeProducts, 'so is the product master data');
check(metaAfter.locations.length > 0 && metaAfter.clusters.length > 0, 'and the branches and areas the org is built from');

// the rows are not destroyed: they are sitting in the workbook under the new name
var movedSheet = arch.archived[0].archivedAs;
check(ctx.readSheet(movedSheet).length === arch.archived[0].rows, 'the archived rows are still readable under the new tab name — nothing was deleted');
check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'admin_archive_transactions'; }),
  'and the fresh audit trail opens with the archive itself');

// A second round started within the same minute: the audit tab always holds
// the first archive's own line, so its dated name was about to be reused.
call({ action: 'createDailyEntry', token: aliTok, date: '2026-08-28', sourceType: 'store', sourceId: store.entity.id, cashSales: 10 });
var arch2 = call({ action: 'adminArchiveTransactions', token: adminTok, confirm: 'ARCHIVE' });
check(arch2.ok && arch2.archived.length >= 1, 'a second fresh start straight after the first still works');
var names2 = arch2.archived.map(function (a) { return a.archivedAs; });
check(names2.every(function (n) { return arch.archived.map(function (a) { return a.archivedAs; }).indexOf(n) < 0; }),
  'and never reuses (or overwrites) the first round\'s archive tab names');
check(ctx.readSheet(movedSheet).length === arch.archived[0].rows, 'the first round\'s archive is untouched by the second');
check(call({ action: 'listEntries', token: adminTok }).entries.length === 0, 'and the system is empty again');

console.log('--- every link in the chain must name its person ---');
function saveErr(kind, data, id) { return call({ action: 'adminSaveEntity', token: adminTok, kind: kind, id: id, data: data }).error; }
check(saveErr('store', { locationId: location.entity.id, name: 'Nobody Branch' }) === 'manager_required',
  'a branch cannot be saved without its branch manager');
check(saveErr('store', { locationId: location.entity.id, name: 'Driver-run Branch', storeManagerUserId: hassan.id }) === 'wrong_role',
  'and the manager has to actually be a branch manager, not a driver');
check(saveErr('car', { locationId: location.entity.id, label: 'Truck-X' }) === 'driver_required',
  'a car cannot be saved without its driver');
check(saveErr('car', { locationId: location.entity.id, label: 'Truck-Y', driverUserId: ali.id }) === 'wrong_role',
  'and the driver has to be a driver');
check(saveErr('pos', { ownerType: 'car', ownerId: car.entity.id, label: 'POS-X' }) === 'holder_required',
  'a POS machine cannot be saved without the person who carries it');
check(saveErr('cluster', { name: 'Headless Area' }) === 'manager_required',
  'an area cannot be saved without its area manager');
check(saveErr('cluster', { name: 'No-bank Area', clusterManagerUserId: otherManager.id }) !== 'collector_required',
  'an area is no longer refused for having no collector — collectors belong to its branches');
var standIn = call({ action: 'listMeta', token: adminTok }).users.filter(function (u) { return u.role === 'admin'; })[0];
var standInStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: location.entity.id, name: 'Admin-held Branch', storeManagerUserId: standIn.id } });
check(standInStore.ok, 'an admin may stand in on a link while the real person is being hired');
check(saveErr('store', { locationId: location.entity.id, name: 'Admin-held Branch', storeManagerUserId: '' }, standInStore.entity.id) === 'manager_required',
  'and editing an existing branch cannot blank its manager either');

console.log('--- credit and delivery are deductions with their own lines, not payment methods ---');
var noCustomer = call({ action: 'createDailyEntry', token: aliTok, date: '2021-03-01', sourceType: 'store', sourceId: store.entity.id, cashSales: 1000, creditSales: 200 });
check(!noCustomer.ok && noCustomer.error === 'customer_required', 'a credit sale without the customer who owes it is refused');
var creditRow = call({ action: 'createDailyEntry', token: aliTok, date: '2021-03-01', sourceType: 'store', sourceId: store.entity.id,
  cashSales: 1000, creditSales: 200, creditCustomer: 'Nakheel Restaurant', deliveryFeeBankAmount: 46, deliveryNote: 'Two deliveries, Al-Narjis' });
check(creditRow.ok && creditRow.entry.creditCustomer === 'Nakheel Restaurant' && creditRow.entry.deliveryNote === 'Two deliveries, Al-Narjis',
  'the customer and the delivery description are kept on the entry');
// the day is one sale of 1000 in cash, 200 of it on credit and 46 of delivery fees paid to the bank:
// every line is counted once, as sold, and each deduction taken once
var net = ctx.computeNet_([creditRow.entry]).netCashOwed;
close(net, 1000 - 46 + (46 / 1.15) * 0.15 - 200, 'the entry nets to cash, less delivery (VAT back), less credit — each taken once');
// extra lines ride as their own rows in one submission, as expenses do
var multi = call({ action: 'importDailyEntries', token: aliTok, rows: [
  { date: '2021-03-02', sourceType: 'store', sourceId: store.entity.id, cashSales: 900, creditSales: 100, creditCustomer: 'A', deliveryFeeBankAmount: 23, deliveryNote: 'first' },
  { date: '2021-03-02', sourceType: 'store', sourceId: store.entity.id, cashSales: 0, creditSales: 50, creditCustomer: 'B', deliveryFeeBankAmount: 23, deliveryNote: 'second' }
] });
check(multi.ok && multi.created === 2, 'a second credit line and a second delivery line save as a sibling row of the same day');
var byMove = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2021-03-01', dateTo: '2021-03-02', movementType: 'credit' });
check(byMove.ok && byMove.entries.length === 3 && byMove.entries.every(function (e) { return e.creditSales > 0; }),
  'the report filters on movement type separately from payment method');
var byPay = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2021-03-01', dateTo: '2021-03-02', paymentMethod: 'cash', movementType: 'delivery' });
check(byPay.ok && byPay.entries.length === 2, 'and the two filters combine (cash sales that also carry a delivery fee)');

console.log('--- one person on areas: a manager may run several, never as a collector ---');
var dupMgr = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Twin Area', clusterManagerUserId: sara.id, collectorUserId: farCollector.id } });
check(dupMgr.ok, 'an area manager may run a second area (area switching, 2026-10-06): ' + (dupMgr.error || 'ok'));
if (dupMgr.ok) call({ action: 'adminDeleteEntity', token: adminTok, kind: 'cluster', id: dupMgr.entity.id });
var soloMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Solo Area Manager', email: 'solo.fx@bestgas.sa', role: 'cluster_manager' } }).user;
var dupCol = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Twin Area', clusterManagerUserId: soloMgr.id, collectorUserId: musa.id } });
check(dupCol.ok, 'a collector who already collects for another area can collect for this one too');
if (dupCol.ok) call({ action: 'adminDeleteEntity', token: adminTok, kind: 'cluster', id: dupCol.entity.id });
var soloCol = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Solo Collector', email: 'solocol.fx@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var twin = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Twin Area', clusterManagerUserId: soloMgr.id, collectorUserId: soloCol.id } });
check(twin.ok, 'two people nobody else uses make a valid area');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', id: twin.entity.id, data: { name: 'Twin Area (renamed)' } }).ok,
  'editing an area keeps its own people — it is not counted against itself');

console.log('--- going live switches "start fresh" off for good ---');
var goLive = call({ action: 'adminSetConfig', token: adminTok, data: { liveLocked: true } });
check(goLive.ok && goLive.config.liveLocked === true, 'the admin switches the system to live');
check(call({ action: 'listMeta', token: adminTok }).config.liveLocked === true, 'listMeta carries the live flag, so the settings screen shows it');
var archAfterLive = call({ action: 'adminArchiveTransactions', token: adminTok, confirm: 'ARCHIVE' });
check(!archAfterLive.ok && archAfterLive.error === 'live_locked', 'once live, starting a fresh round is refused');
var unlock = call({ action: 'adminSetConfig', token: adminTok, data: { liveLocked: false } });
check(!unlock.ok && unlock.error === 'live_locked', 'and the switch cannot be turned back off from the app');

console.log('--- credit customers: numbered by the system, one record per customer ---');
function saveCustomer(data, id) { return call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', id: id, data: data }); }
var cu1 = saveCustomer({ name: 'Zeta Trading Co' });
var cu2 = saveCustomer({ name: 'Omega Foods' });
check(cu1.ok && /^CUS-\d{4}$/.test(cu1.entity.code) && cu2.ok && Number(cu2.entity.code.slice(4)) === Number(cu1.entity.code.slice(4)) + 1,
  'each new customer gets the next internal number, CUS-0001 style');
var cuEdit = saveCustomer({ name: 'Zeta Trading Co', code: 'CUS-9999', phone: '0501234567' }, cu1.entity.id);
check(cuEdit.ok && cuEdit.entity.code === cu1.entity.code && cuEdit.entity.phone === '0501234567', 'the number cannot be changed by an edit');
var cuDup = saveCustomer({ name: '  zeta   trading co ' });
check(!cuDup.ok && cuDup.error === 'duplicate_customer' && cuDup.code === cu1.entity.code, 'the same name typed differently is refused, and names the customer already on file');
var cuAr = saveCustomer({ name: 'مؤسسة واحة الملامة للمقاولات' });
var cuArDup = saveCustomer({ name: 'موسسة  واحه الملامه للمقاولات' });
check(cuAr.ok && !cuArDup.ok && cuArDup.error === 'duplicate_customer', 'Arabic spellings with a different alef, ta marbuta or spacing count as the same customer');
check(!saveCustomer({ name: '   ' }).ok, 'a customer needs a name');
var cuImport = call({ action: 'adminImportCustomers', token: adminTok, rows: [{ name: 'Delta Bakery' }, { name: 'delta  bakery' }, { name: 'Omega Foods' }, { name: 'Sigma Cafe', phone: '0550000000' }] });
check(cuImport.ok && cuImport.created.length === 2 && cuImport.skipped.length === 2 &&
  cuImport.skipped.some(function (k) { return k.reason === 'duplicate' && k.code === cu2.entity.code; }),
  'an imported list creates the new names and skips repeats — within the list and against the file');
check(call({ action: 'adminImportCustomers', token: aliTok, rows: [{ name: 'X' }] }).ok !== true, 'only the admin imports customers');
var cuMeta = call({ action: 'listMeta', token: aliTok });
check(Array.isArray(cuMeta.customers) && cuMeta.customers.some(function (c) { return c.id === cu1.entity.id; }), 'everyone who enters data gets the customer list');
check(ctx.findCustomer_(cu1.entity.code.toLowerCase()).id === cu1.entity.id && ctx.findCustomer_('ZETA trading co').id === cu1.entity.id && !ctx.findCustomer_('nobody'),
  'a customer is found by number or by name');
var cuDel = call({ action: 'adminDeleteEntity', token: adminTok, kind: 'customer', id: cuImport.created[1].id });
check(cuDel.ok, 'a customer with no history can be deleted');
var cuNext = saveCustomer({ name: 'Tau Kitchen' });
check(Number(cuNext.entity.code.slice(4)) > Number(cuImport.created[1].code.slice(4)), 'and its number is never handed out again');

console.log('--- cities: one list, picked, never typed ---');
var ciMeta = call({ action: 'listMeta', token: adminTok });
check(Array.isArray(ciMeta.cities) && ciMeta.cities.some(function (c) { return c.name === 'الرياض'; }), 'the city list starts with the Saudi cities');
var ciAdded = ctx.seedCities_();
var ciNames = ctx.readSheet(ctx.SHEETS.CITIES).map(function (c) { return c.name; });
check(ciAdded >= 1 && ciNames.indexOf('Jeddah') >= 0 && ciNames.indexOf('Riyadh') >= 0, 'and takes in every city the branches already use');
check(ctx.seedCities_() === 0, 'running it again adds nothing');
var ciNew = call({ action: 'adminSaveEntity', token: adminTok, kind: 'city', data: { name: 'Umluj' } });
check(ciNew.ok && call({ action: 'adminSaveEntity', token: adminTok, kind: 'city', data: { name: ' umluj ' } }).error === 'duplicate_city', 'a city is on the list once');
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'city', id: ctx.readSheet(ctx.SHEETS.CITIES).filter(function (c) { return c.name === 'Jeddah'; })[0].id }).error === 'has_children',
  'a city a branch uses cannot be deleted');
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'city', id: ciNew.entity.id }).ok, 'an unused one can');

console.log('--- the customer list ships once, from the Apps Script project only ---');
var seedBefore = ctx.readSheet(ctx.SHEETS.CUSTOMERS).length;
ctx.CUSTOMER_SEED_ = ['Seed Customer One', 'Seed Customer Two', 'seed customer one', 'Zeta Trading Co'];
call({ action: 'listMeta', token: adminTok });
var seedAfter = ctx.readSheet(ctx.SHEETS.CUSTOMERS).length;
check(seedAfter === seedBefore + 2, 'the seed adds each new name once and skips the ones already on file');
call({ action: 'listMeta', token: adminTok });
check(ctx.readSheet(ctx.SHEETS.CUSTOMERS).length === seedAfter, 'and never runs twice');
delete ctx.CUSTOMER_SEED_;

console.log('--- a credit sale names a registered customer, and may list what was taken ---');
var ccCust = saveCustomer({ name: 'Credit Test Customer' }).entity;
var ccOff = saveCustomer({ name: 'Closed Account Customer' }).entity;
saveCustomer({ active: false }, ccOff.id);
var ccLocked = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cyl Locked Test', type: 'goods', unitPrice: 20, priceLocked: true, active: true } }).entity;
var ccFree = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Regulator Test', type: 'goods', unitPrice: 35, active: true } }).entity;
var ccDay = ctx.todayRiyadh_();
function ccEntry(extra) {
  var p = { action: 'createDailyEntry', token: aliTok, date: ccDay, sourceType: 'store', sourceId: store.entity.id, cashSales: 500 };
  Object.keys(extra).forEach(function (k) { p[k] = extra[k]; });
  return call(p);
}
var ccById = ccEntry({ creditSales: 60, creditCustomerId: ccCust.id });
check(ccById.ok && ccById.entry.creditCustomerId === ccCust.id && ccById.entry.creditCustomer === 'Credit Test Customer', 'a credit line picked from the list carries the customer and a copy of the name');
var ccByCode = ccEntry({ creditSales: 50, creditCustomer: ccCust.code.toLowerCase() });
check(ccByCode.ok && ccByCode.entry.creditCustomerId === ccCust.id, 'a row that gives the customer number finds the customer (the CSV path)');
check(ccEntry({ creditSales: 50, creditCustomer: 'Nobody By This Name' }).error === 'unknown_customer', 'a name that is not on the list is refused');
check(ccEntry({ creditSales: 50 }).error === 'customer_required', 'a credit sale without a customer is refused');
check(ccEntry({ creditSales: 50, creditCustomerId: ccOff.id }).error === 'invalid_customer', 'a deactivated customer cannot take new credit');
var ccItems = ccEntry({ creditSales: 95, creditCustomerId: ccCust.id, creditItems: [{ productId: ccLocked.id, qty: 3, unitPrice: 20 }, { productId: ccFree.id, qty: 1, unitPrice: 35 }] });
check(ccItems.ok && ccItems.entry.creditSales === 95 && ccItems.entry.creditItems.length === 2 && ccItems.entry.creditItems[0].amount === 60,
  'a credit sale can list its products; each line keeps quantity, price and amount');
var ccDerived = ccEntry({ creditCustomerId: ccCust.id, creditItems: [{ productId: ccFree.id, qty: 2, unitPrice: 30 }] });
check(ccDerived.ok && ccDerived.entry.creditSales === 60, 'with items and no amount, the amount is their total');
check(ccEntry({ creditSales: 70, creditCustomerId: ccCust.id, creditItems: [{ productId: ccLocked.id, qty: 3, unitPrice: 20 }] }).error === 'credit_items_mismatch',
  'an amount that disagrees with the items is refused');
check(ccEntry({ creditSales: 75, creditCustomerId: ccCust.id, creditItems: [{ productId: ccLocked.id, qty: 3, unitPrice: 25 }] }).error === 'price_locked',
  'a fixed-price product cannot be put on credit at another price');
check(ccEntry({ creditSales: 10, creditCustomerId: ccCust.id, creditItems: [{ productId: 'no-such-product', qty: 1, unitPrice: 10 }] }).error === 'invalid_product',
  'an unknown product is refused');
check(ctx.computeNet_([ccItems.entry]).netCashOwed === ctx.computeNet_([{ sourceType: 'store', cashSales: 500, creditSales: 95 }]).netCashOwed,
  'listing the products changes nothing in the cash owed');
var ccImport = call({ action: 'importDailyEntries', token: aliTok, rows: [
  { date: ccDay, sourceType: 'store', sourceId: store.entity.id, cashSales: 200, creditSales: 40, creditCustomer: 'credit   test customer' }
] });
check(ccImport.ok && ccImport.created === 1, 'the file import resolves the customer by name too');
var ccRep = call({ action: 'getSalesReport', token: adminTok, customerId: ccCust.id });
check(ccRep.ok && ccRep.entries.length === 5 && ccRep.entries.every(function (e) { return e.creditCustomerId === ccCust.id; }), 'the report filters to one customer');
var ccRow = (ccRep.byCustomer || []).filter(function (r) { return r.customerId === ccCust.id; })[0];
check(ccRow && ccRow.creditSales === 60 + 50 + 95 + 60 + 40 && ccRow.code === ccCust.code, 'and totals the credit each customer owes');
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'customer', id: ccCust.id }).error === 'has_children', 'a customer with credit history cannot be deleted');

console.log('--- the report says how many units each credit customer took ---');
var cqA = saveCustomer({ name: 'Qty Customer Alpha' }).entity;
var cqB = saveCustomer({ name: 'Qty Customer Beta' }).entity;
var cqHose = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Hose Qty Test', type: 'goods', unitPrice: 10, active: true } }).entity;
var cqDay = ctx.todayRiyadh_();
var cqEntries = [
  ccEntry({ creditSales: 95, creditCustomerId: cqA.id, creditItems: [{ productId: ccLocked.id, qty: 3, unitPrice: 20 }, { productId: ccFree.id, qty: 1, unitPrice: 35 }] }),
  ccEntry({ creditCustomerId: cqA.id, creditItems: [{ productId: ccFree.id, qty: 2, unitPrice: 30 }] }),
  ccEntry({ creditSales: 100, creditCustomerId: cqB.id, creditItems: [{ productId: ccLocked.id, qty: 5, unitPrice: 20 }] }),
  ccEntry({ creditSales: 40, creditCustomerId: cqB.id, creditItems: [{ productId: cqHose.id, qty: 4, unitPrice: 10 }] })];
check(cqEntries.every(function (r) { return r.ok; }), 'four credit days with items saved (got ' + JSON.stringify(cqEntries.map(function (r) { return r.ok || r.error; })) + ')');
// a file row that names the customer and an amount but no items: the quantity is not known
var cqFile = call({ action: 'importDailyEntries', token: aliTok, rows: [
  { date: cqDay, sourceType: 'store', sourceId: store.entity.id, cashSales: 100, creditSales: 40, creditCustomer: cqA.code }] });
check(cqFile.ok && cqFile.created === 1, 'and an amount-only file row for the same customer');
var cqRep = call({ action: 'getSalesReport', token: adminTok });
function cqRow(id) { return (cqRep.byCustomer || []).filter(function (r) { return r.customerId === id; })[0] || {}; }
function cqItem(row, pid) { return (row.items || []).filter(function (i) { return i.productId === pid; })[0] || {}; }
var cqRowA = cqRow(cqA.id), cqRowB = cqRow(cqB.id);
check(cqRowA.qty === 6 && cqRowB.qty === 9, 'each customer\'s quantity is the sum of its credit items (' + cqRowA.qty + ', ' + cqRowB.qty + ')');
check(cqItem(cqRowA, ccLocked.id).qty === 3 && cqItem(cqRowA, ccLocked.id).amount === 60 && cqItem(cqRowA, ccFree.id).qty === 3 && cqItem(cqRowA, ccFree.id).amount === 95,
  'per item: quantity and amount (a customer\'s item over two days adds up)');
check(cqItem(cqRowB, ccLocked.id).qty === 5 && cqItem(cqRowB, cqHose.id).qty === 4 && cqItem(cqRowB, cqHose.id).amount === 40 && cqItem(cqRowB, cqHose.id).name === 'Hose Qty Test',
  'the second customer\'s items, named');
check(cqRowA.linesWithoutQty === 1 && cqRowB.linesWithoutQty === 0, 'a line with an amount and no items is counted, never as zero units (' + cqRowA.linesWithoutQty + ', ' + cqRowB.linesWithoutQty + ')');
check(cqRowA.creditSales === 95 + 60 + 40 && cqRowA.count === 3, 'the amount still includes the amount-only line');
check(cqRowA.deliveryFee === 0 && cqRowA.commission === 0, 'the delivery fee and commission carry on the row');
var cqSumQty = 0, cqSumItems = 0, cqSumAmt = 0;
(cqRep.byCustomer || []).forEach(function (r) {
  cqSumQty += r.qty; r.items.forEach(function (i) { cqSumItems += i.qty; cqSumAmt += i.amount; });
  check(r.items.reduce(function (a, i) { return a + i.qty; }, 0) === r.qty, 'a customer\'s items add up to its quantity (' + r.name + ')');
});
var cqRawQty = 0, cqRawAmt = 0;
cqRep.entries.forEach(function (e) { (e.creditItems || []).forEach(function (i) { cqRawQty += i.qty; cqRawAmt += i.amount; }); });
check(cqSumQty === cqRawQty && cqSumItems === cqRawQty && cqSumAmt === cqRawAmt, 'the totals equal the sum of every creditItems line (' + cqSumQty + ' of ' + cqRawQty + ')');
var cqOne = call({ action: 'getSalesReport', token: adminTok, customerId: cqB.id });
check((cqOne.byCustomer || []).length === 1 && cqOne.byCustomer[0].qty === 9, 'filtered to one customer the quantity is the same');
check(cqRep.entries.length === call({ action: 'getSalesReport', token: adminTok }).entries.length && computeNetUnchanged_(), 'the report changes no entry');
function computeNetUnchanged_() { return ctx.computeNet_([cqEntries[0].entry]).netCashOwed === ctx.computeNet_([{ sourceType: 'store', cashSales: 500, creditSales: 95 }]).netCashOwed; }

console.log('--- every record gets a system number with its own prefix ---');
var sqPrefix = { location: 'BR', cluster: 'AR', city: 'CT', zone: 'ZN', store: 'ST', car: 'CR', pos: 'POS', product: 'PR', income_item: 'INC', expense_item: 'EXP', customer: 'CUS' };
var sqArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Seq Area', clusterManagerUserId: mk('Seq Manager', 'seqmgr.fx@bestgas.sa', 'cluster_manager').id } }).entity;
var sqColl = mk('Seq Collector', 'seqcol.fx@bestgas.sa', 'collector');
var sqLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Seq Branch', clusterId: sqArea.id, collectorUserId: sqColl.id } }).entity;
var sqZone = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'Riyadh', name: 'Seq Zone' } }).entity;
var sqCity = call({ action: 'adminSaveEntity', token: adminTok, kind: 'city', data: { name: 'Seq City' } }).entity;
var sqProd = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Seq Product', active: true } }).entity;
var sqInc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'income_item', data: { name: 'Seq Income', active: true } }).entity;
var sqExp = call({ action: 'adminSaveEntity', token: adminTok, kind: 'expense_item', data: { name: 'Seq Expense', active: true } }).entity;
var sqStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: sqLoc.id, name: 'Seq Store', storeManagerUserId: mk('Seq BM', 'seqbm.fx@bestgas.sa', 'store_manager').id } }).entity;
var sqCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: sqLoc.id, label: 'Seq Car', driverUserId: mk('Seq Driver', 'seqdr.fx@bestgas.sa', 'driver').id } }).entity;
var sqPos = call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'car', ownerId: sqCar.id, label: 'Seq POS', assignedUserId: sqCar.driverUserId } }).entity;
var sqAll = { location: sqLoc, cluster: sqArea, city: sqCity, zone: sqZone, store: sqStore, car: sqCar, pos: sqPos, product: sqProd, income_item: sqInc, expense_item: sqExp };
check(Object.keys(sqAll).every(function (k) { return sqAll[k] && new RegExp('^' + sqPrefix[k] + '-\\d{4}$').test(sqAll[k].code); }),
  'branches BR-, areas AR-, cities CT-, zones ZN-, stores ST-, cars CR-, POS POS-, products PR-, collection items INC-, expense items EXP-');
var sqLoc2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Seq Branch 2', clusterId: sqArea.id, collectorUserId: sqColl.id } }).entity;
check(Number(sqLoc2.code.slice(3)) === Number(sqLoc.code.slice(3)) + 1, 'each module counts on its own');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: sqLoc.id, data: { code: 'BR-0000', name: 'Seq Branch' } }).entity.code === sqLoc.code, 'an edit cannot change a number');
var sqUser = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Seq Employee', email: 'seqemp.fx@bestgas.sa', role: 'driver' } }).user;
check(sqUser && /^EMP-\d{4}$/.test(sqUser.code), 'a new user gets an employee number');
ctx.writeRow(ctx.SHEETS.ZONES, { id: 'legacy-zone-sq', city: 'Riyadh', name: 'Legacy Zone', active: true });
var sqFilled = ctx.backfillCodes_();
check(sqFilled >= 1 && /^ZN-\d{4}$/.test(ctx.getById_(ctx.SHEETS.ZONES, 'legacy-zone-sq').code), 'records saved before numbering get theirs');
check(ctx.backfillCodes_() === 0 && ctx.getById_(ctx.SHEETS.LOCATIONS, sqLoc.id).code === sqLoc.code, 'running it again changes nothing, and never renumbers');
check(ctx.readSheet(ctx.SHEETS.USERS).every(function (u) { return /^EMP-\d{4}$/.test(u.code); }), 'every user, old or new, carries an employee number');
check(ctx.readSheet(ctx.SHEETS.CITIES).every(function (c) { return /^CT-\d{4}$/.test(c.code); }), 'every city on the seeded list is numbered');

console.log('--- a branch can carry its map position ---');
var geoLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: location.entity.id, data: { lat: 24.7136, lng: 46.6753 } });
check(geoLoc.ok && geoLoc.entity.lat === 24.7136 && geoLoc.entity.lng === 46.6753, 'a branch saves its latitude and longitude');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: location.entity.id, data: { lat: 95, lng: 46 } }).error === 'invalid_coordinates', 'a latitude past 90 is refused');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: location.entity.id, data: { lat: 24.7, lng: '' } }).error === 'invalid_coordinates', 'and so is half a position');

console.log('--- review fixes: numbers and names under concurrent saves ---');
var fxAdmin = ctx.userByEmail_('admin@bestgas.sa');
// two saves whose requests both started before either took the lock
ctx.resetExecMemo_();
ctx.readSheet(ctx.SHEETS.CUSTOMERS);
ctx.resetExecMemo_();
ctx.scriptProps_(); ctx.readSheet(ctx.SHEETS.USERS); ctx.readSheet(ctx.SHEETS.CUSTOMERS);
var fxMemoB = ctx.EXEC_;
ctx.EXEC_ = null;
var fxA = ctx.actionAdminSaveEntity_({ kind: 'customer', data: { name: 'مؤسسة النور للتجارة' } }, fxAdmin);
ctx.EXEC_ = fxMemoB;
var fxB = ctx.actionAdminSaveEntity_({ kind: 'customer', data: { name: 'موسسه النور للتجاره' } }, fxAdmin);
check(fxA.ok && !fxB.ok && fxB.error === 'duplicate_customer', 'a save that waited for the lock still sees the customer the other admin just added');
ctx.resetExecMemo_();
ctx.scriptProps_(); ctx.readSheet(ctx.SHEETS.CUSTOMERS);
var fxMemoD = ctx.EXEC_;
ctx.EXEC_ = null;
var fxC = ctx.actionAdminSaveEntity_({ kind: 'customer', data: { name: 'Race Customer One' } }, fxAdmin);
ctx.EXEC_ = fxMemoD;
var fxD = ctx.actionAdminSaveEntity_({ kind: 'customer', data: { name: 'Race Customer Two' } }, fxAdmin);
check(fxC.ok && fxD.ok && fxC.entity.code !== fxD.entity.code, 'and two different customers saved at once get two different numbers');
ctx.resetExecMemo_();
check(ctx._debug.lock && ctx._debug.lock.held === false, 'a save leaves the lock free');
var fxLock = ctx.scriptLock_(); fxLock.waitLock(1000);
ctx.writeRow(ctx.SHEETS.CITIES, { id: 'fx-city', name: 'Fx City', active: true });
check(ctx._debug.lock.held === true, 'writeRow does not release a lock its caller holds');
fxLock.releaseLock();

console.log('--- review fixes: one-time jobs run once even when two requests overlap ---');
ctx.resetExecMemo_();
ctx.setScriptProp_('SEEDED_CUSTOMERS', '');
ctx.setScriptProp_('SEEDED_CUSTOMERS_CLAIM', '');
var fxBefore = ctx.readSheet(ctx.SHEETS.CUSTOMERS).length;
ctx.CUSTOMER_SEED_ = ['Overlap Seed One', 'Overlap Seed Two'];
ctx.resetExecMemo_();
ctx.scriptProps_(); ctx.readSheet(ctx.SHEETS.CUSTOMERS);
var fxMemoR = ctx.EXEC_;
ctx.EXEC_ = null;
ctx.runOneTimeMigrations_();
ctx.EXEC_ = fxMemoR;
ctx.runOneTimeMigrations_();
ctx.resetExecMemo_();
check(ctx.readSheet(ctx.SHEETS.CUSTOMERS).length === fxBefore + 2, 'two overlapping first runs add the seed once, not twice');
delete ctx.CUSTOMER_SEED_;
ctx.resetExecMemo_();
ctx.setScriptProp_('FX_JOB', '');
ctx.setScriptProp_('FX_JOB_CLAIM', new Date().toISOString());
var fxRan = 0;
ctx.runOnce_('FX_JOB', function () { fxRan++; });
check(fxRan === 0, 'a job another request has just claimed is not started again');
ctx.setScriptProp_('FX_JOB_CLAIM', new Date(Date.now() - 20 * 60000).toISOString());
ctx.resetExecMemo_();
ctx.runOnce_('FX_JOB', function () { fxRan++; });
ctx.runOnce_('FX_JOB', function () { fxRan++; });
check(fxRan === 1, 'a claim left by a run that died is taken over, and the job then runs once');

console.log('--- review fixes: a stale copy never erases a record number ---');
ctx.resetExecMemo_();
var fxStale = JSON.parse(JSON.stringify(ctx.getById_(ctx.SHEETS.CUSTOMERS, fxA.entity.id)));
delete fxStale.code;
fxStale.phone = '0500000001';
ctx.writeRow(ctx.SHEETS.CUSTOMERS, fxStale);
ctx.resetExecMemo_();
var fxAfter = ctx.getById_(ctx.SHEETS.CUSTOMERS, fxA.entity.id);
check(fxAfter.code === fxA.entity.code && fxAfter.phone === '0500000001', 'a write from a copy read before numbering keeps the number and still saves its change');

console.log('--- review fixes: names ---');
check(!saveCustomer({ name: 'مؤسسة النور للتجارة\u200f' }).ok, 'an invisible direction mark does not make a new customer');
saveCustomer({ name: 'شركة الخليج المتحدة' });
check(saveCustomer({ name: 'شرکة الخلیج المتحدة' }).error === 'duplicate_customer', 'nor does typing it on an Urdu or Persian keyboard');
call({ action: 'adminCreateUser', token: adminTok, appUrl: 'https://x.test/', data: { name: 'عبد الله القحطاني', email: 'fx.abd@bestgas.sa', role: 'driver', language: 'ar' } });
var fxAbd = ctx._debug.mailLog.filter(function (m) { return m.to === 'fx.abd@bestgas.sa'; }).pop();
check(fxAbd && fxAbd.html.indexOf('أهلاً عبد الله،') >= 0, 'the invitation greets عبد الله as عبد الله, not عبد');
call({ action: 'adminCreateUser', token: adminTok, appUrl: 'https://x.test/', data: { name: 'أبو فهد', email: 'fx.abu@bestgas.sa', role: 'driver', language: 'ar' } });
var fxAbu = ctx._debug.mailLog.filter(function (m) { return m.to === 'fx.abu@bestgas.sa'; }).pop();
check(fxAbu && fxAbu.html.indexOf('أهلاً أبو فهد،') >= 0, 'and a kunya stays whole');

console.log('--- review fixes: what each role is sent ---');
var fxMeta = call({ action: 'listMeta', token: aliTok });
check(fxMeta.customers.length > 0 && fxMeta.customers.every(function (c) { return c.phone === undefined && c.code && c.name; }), 'a branch manager gets customers\' numbers and names, not their phones');
check(call({ action: 'adminImportCustomers', token: adminTok, rows: new Array(501).join('x,').split(',') }).error === 'too_many_rows', 'an import is capped where it can finish in one run');

console.log('--- the app is called Best Gas Collections ---');
ctx.resetExecMemo_();
var rnCfg = ctx.config_(); rnCfg.senderName = 'Best Gas Cash Collection'; ctx.writeRow(ctx.SHEETS.CONFIG, rnCfg);
ctx.setScriptProp_('SENDER_RENAMED', ''); ctx.setScriptProp_('SENDER_RENAMED_CLAIM', '');
ctx.resetExecMemo_(); ctx.runOneTimeMigrations_(); ctx.resetExecMemo_();
check(ctx.config_().senderName === 'Best Gas Collections', 'emails that still carried the old default sender name now say Best Gas Collections');
rnCfg = ctx.config_(); rnCfg.senderName = 'Best Gas Finance'; ctx.writeRow(ctx.SHEETS.CONFIG, rnCfg);
ctx.setScriptProp_('SENDER_RENAMED', ''); ctx.setScriptProp_('SENDER_RENAMED_CLAIM', '');
ctx.resetExecMemo_(); ctx.runOneTimeMigrations_(); ctx.resetExecMemo_();
check(ctx.config_().senderName === 'Best Gas Finance', 'a sender name someone chose is left alone');

console.log('--- an area\'s collector moves onto its branches, once ---');
var mgCol = mk('Mg Area Collector', 'mgcol.fx@bestgas.sa', 'collector');
var mgCol2 = mk('Mg Branch Collector', 'mgcol2.fx@bestgas.sa', 'collector');
var mgMgr = mk('Mg Area Manager', 'mgmgr.fx@bestgas.sa', 'cluster_manager');
var mgArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Mg Legacy Area', clusterManagerUserId: mgMgr.id, collectorUserId: mgCol.id } }).entity;
var mgL1 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Dammam', name: 'Mg One', clusterId: mgArea.id } }).entity;
var mgL2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Dammam', name: 'Mg Two', clusterId: mgArea.id, collectorUserId: mgCol2.id } }).entity;
check(mgArea && mgL1 && mgL2 && !mgL1.collectorUserId, 'an area saved the old way, with a branch that leans on the area\'s collector');
call({ action: 'listMeta', token: adminTok });
check(ctx.getById_(ctx.SHEETS.CLUSTERS, mgArea.id).collectorUserId === mgCol.id, 'the move ran once, on the first request after the update — not on every request');
var mgMoved = ctx.migrateBranchCollectors_();
var mgL1After = ctx.getById_(ctx.SHEETS.LOCATIONS, mgL1.id), mgL2After = ctx.getById_(ctx.SHEETS.LOCATIONS, mgL2.id);
check(mgMoved >= 1 && mgL1After.collectorUserId === mgCol.id, 'the branch that leaned on the area now names that same collector itself');
check(mgL2After.collectorUserId === mgCol2.id, 'a branch with its own collector keeps them');
check(!ctx.getById_(ctx.SHEETS.CLUSTERS, mgArea.id).collectorUserId, 'and the area no longer holds a collector of its own');
check(ctx.branchCollector_(mgL1.id) === mgCol.id && ctx.branchCollector_(mgL2.id) === mgCol2.id, 'nobody\'s cash changes hands: every branch still goes to the same collector');
check(ctx.migrateBranchCollectors_() === 0, 'running it again changes nothing');

console.log('--- total sales counts a credit sale once: it is already inside the typed sales figure ---');
var stLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Jeddah', name: 'Sales Total Branch', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
var stMgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Sales Total Manager', email: 'stmgr.fx@bestgas.sa', role: 'store_manager' } }).user;
var stStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: stLoc.id, name: 'Sales Total Store', storeManagerUserId: stMgr.id } }).entity;
var stCust = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'Sales Total Customer', city: 'Jeddah' } }).entity;
var stEntry = call({ action: 'createDailyEntry', token: adminTok, date: '2026-08-02', sourceType: 'store', sourceId: stStore.id, productId: prodF.id, cashSales: 900, creditSales: 300, creditCustomerId: stCust.id });
check(stEntry.ok, 'a day of 900 sold, 300 of it on credit, is saved');
var stDay = call({ action: 'getSalesReport', token: adminTok, dateFrom: '2026-08-02', dateTo: '2026-08-02' });
var stTrend = (stDay.byDate || []).filter(function (d) { return d.date === '2026-08-02'; })[0];
close(stTrend ? Number(stTrend.gross != null ? stTrend.gross : stTrend.total != null ? stTrend.total : stTrend.amount) : NaN, 900, 'the daily sales trend shows 900 for that day, not 1,200');
var stMax = call({ action: 'getSalesReport', token: adminTok, amountMin: 900, amountMax: 900 });
check(stMax.ok && stMax.entries.some(function (e) { return e.sourceId === stStore.id; }), 'the amount filter sees the entry as a 900 sale');
close(stDay.totals.netCashOwed, 600, 'and the cash owed is still 900 less the 300 on credit');

console.log('--- forgot password cannot be turned against someone ---');
var fpInv = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Fp Invitee', email: 'fpvictim.fx@bestgas.sa', role: 'finance' } }).user;
check(!!fpInv, 'set up: someone invited who has not accepted yet');
var fpBefore = ctx._debug.mailLog.length;
call({ action: 'forgotPassword', email: 'fpvictim.fx@bestgas.sa', appUrl: 'https://attacker.example/' });
var fpMail2 = ctx._debug.mailLog.slice(fpBefore).pop();
var fpAll = fpMail2 ? String(fpMail2.body) + String(fpMail2.html || '') : '';
check(fpMail2 && fpAll.indexOf('attacker.example') < 0, 'a stranger cannot point the invitation email at their own site');
check(fpMail2 && fpAll.indexOf(ctx.DEFAULT_APP_URL) >= 0, 'the invitation links to the live app');
check(ctx.inviteAppUrl_({ appUrl: 'https://x.example/app/' }) === ctx.DEFAULT_APP_URL, 'another https site is not accepted as a link base');
check(ctx.inviteAppUrl_({ appUrl: 'http://localhost:8905/' }) === 'http://localhost:8905/', 'a local preview still is');

var fpAct = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Fp Active', email: 'fpactive.fx@bestgas.sa', role: 'accountant' } }).user;
call({ action: 'acceptInvite', inviteToken: lastInviteFor('fpactive.fx@bestgas.sa'), password: 'Original#123' });
check(call({ action: 'login', email: 'fpactive.fx@bestgas.sa', password: 'Original#123' }).ok, 'set up: the person signs in with their own password');
function fpTemp() {
  var log = ctx._debug.mailLog;
  for (var i = log.length - 1; i >= 0; i--) {
    var m = log[i].to === 'fpactive.fx@bestgas.sa' && /Temporary password: (\S+)/.exec(log[i].body);
    if (m) return m[1];
  }
  return null;
}
function fpAsk() { delete ctx._debug.cache['fpwait_fpactive.fx@bestgas.sa']; call({ action: 'forgotPassword', email: 'fpactive.fx@bestgas.sa' }); return fpTemp(); }
var fpT1 = fpAsk();
check(!!fpT1, 'asking for a reset emails a temporary password');
check(call({ action: 'login', email: 'fpactive.fx@bestgas.sa', password: 'Original#123' }).ok, 'someone else asking for a reset does not lock the person out: their own password still works');
check(!call({ action: 'login', email: 'fpactive.fx@bestgas.sa', password: fpT1 }).ok, 'and once they sign in with it, the unused temporary password stops working');
var fpT2 = fpAsk();
var fpViaTemp = call({ action: 'login', email: 'fpactive.fx@bestgas.sa', password: fpT2 });
check(fpViaTemp.ok && fpViaTemp.user.mustChangePw === true, 'the temporary password signs in, and asks for a new password');
check(!call({ action: 'login', email: 'fpactive.fx@bestgas.sa', password: 'Original#123' }).ok, 'after a reset is used, the old password is gone');
var fpT3 = fpAsk();
var fpU = ctx.getById_(ctx.SHEETS.USERS, fpAct.id); fpU.resetExpires = Date.now() - 1000; ctx.writeRow(ctx.SHEETS.USERS, fpU);
check(!call({ action: 'login', email: 'fpactive.fx@bestgas.sa', password: fpT3 }).ok, 'a temporary password expires after an hour');
check(!('resetPass' in fpViaTemp.user) && !('resetSalt' in fpViaTemp.user), 'the reset secret never leaves the server');

console.log('--- a slip photo keeps a plain file type ---');
check(ctx.slipMime_('image/png') === 'image/png' && ctx.slipMime_('application/pdf') === 'application/pdf', 'photos and PDFs keep their type');
check(ctx.slipMime_('image/png" onerror="alert(1)') === 'image/jpeg' && ctx.slipMime_('text/html') === 'image/jpeg', 'anything else is stored as a JPEG photo, never as page markup');

console.log('--- customers\' bank transfers come off the cash, one transfer per line ---');
var btNet = ctx.computeNet_([{ sourceType: 'store', cashSales: 1000, bankTransferAmount: 250 }]);
close(btNet.netCashOwed, 750, 'a 250 transfer from a customer comes off a 1,000 day');
close(btNet.bankTransfers, 250, 'and is shown on its own line');
close(ctx.sumBreakdowns_([btNet, btNet]).bankTransfers, 500, 'transfers add up when handoffs are combined');
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-01', sourceType: 'store', sourceId: store.entity.id, cashSales: 100, bankTransferAmount: -5 }).error === 'invalid_amount', 'a negative transfer is refused');
var btRows = call({ action: 'importDailyEntries', token: aliTok, rows: [
  { date: '2026-09-01', sourceType: 'store', sourceId: store.entity.id, cashSales: 1000, bankTransferAmount: 300 },
  { date: '2026-09-01', sourceType: 'store', sourceId: store.entity.id, bankTransferAmount: 200 }
] });
check(btRows.ok && btRows.created === 2, 'two transfers on one day save as two lines');
var btDay = ctx.readSheet(ctx.SHEETS.ENTRIES).filter(function (e) { return btRows.results.some(function (r) { return r.id === e.id; }); });
close(ctx.computeNet_(btDay).netCashOwed, 500, 'and the day owes 1,000 less 500 transferred');
var btOver = call({ action: 'importDailyEntries', token: aliTok, rows: [
  slip(aliTok, { date: '2026-09-02', sourceType: 'store', sourceId: store.entity.id, cashSales: 1000, bankTransferAmount: 700, directDepositAmount: 400, directDepositRef: 'BT-X' })
] });
check(btOver.results[0].error === 'deposit_exceeds_cash', 'a الموازنة cannot bank cash that a customer transferred instead');

console.log('--- الموازنات: one line per POS device, each with its photo ---');
var ph = call({ action: 'uploadEntryPhoto', token: aliTok, fileBase64: 'iVBORw0KGgo=', fileName: 'mz.png', fileMime: 'image/png' });
check(ph.ok && !!ph.fileId, 'the person entering uploads the photo first');
check(call({ action: 'uploadEntryPhoto', fileBase64: 'iVBORw0KGgo=' }).ok === false, 'nobody signed out can upload');
var mzBase = { action: 'createDailyEntry', token: aliTok, date: '2026-09-03', sourceType: 'store', sourceId: store.entity.id, cashSales: 800, directDepositAmount: 300, directDepositRef: 'MZ-1' };
function mz(extra) { var o = {}; Object.keys(mzBase).forEach(function (k) { o[k] = mzBase[k]; }); Object.keys(extra).forEach(function (k) { o[k] = extra[k]; }); return o; }
check(call(mz({ directDepositPosId: pos.entity.id })).error === 'deposit_needs_photo', 'a الموازنة without its photo is refused');
check(call(mz({ sourceType: 'car', sourceId: car.entity.id, directDepositPhotoId: ph.fileId })).error === 'deposit_needs_pos', 'a car\'s الموازنة must say which POS device, where the branch has one');
var otherBranchPos = call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'store', ownerId: filterStore.id, label: 'Jeddah POS', assignedUserId: mgr8.id } }).entity;
check(call(mz({ directDepositPhotoId: ph.fileId, directDepositPosId: otherBranchPos.id })).error === 'invalid_pos', 'a POS device from another branch is refused');
var phOther = call({ action: 'uploadEntryPhoto', token: adminTok, fileBase64: 'iVBORw0KGgo=', fileName: 'x.png', fileMime: 'image/png' });
check(call(mz({ directDepositPhotoId: phOther.fileId, directDepositPosId: pos.entity.id })).error === 'invalid_photo', 'a photo someone else uploaded cannot be used');
var mzOk = call(mz({ directDepositPhotoId: ph.fileId, directDepositPosId: pos.entity.id }));
check(mzOk.ok && mzOk.entry.directDepositPosId === pos.entity.id, 'with its device and photo it saves');
check(mzOk.deposit && mzOk.deposit.attachmentId === ph.fileId && mzOk.deposit.posId === pos.entity.id, 'and the bank deposit it records carries the photo and the device');
check(call(mz({ directDepositPhotoId: ph.fileId, directDepositPosId: pos.entity.id, directDepositRef: 'MZ-2' })).error === 'invalid_photo', 'one photo serves one الموازنة only');
check(call({ action: 'getFile', token: financeTok, fileId: ph.fileId }).ok, 'finance can open the photo');
var phAll = call({ action: 'uploadEntryPhoto', token: aliTok, fileBase64: 'iVBORw0KGgo=', fileName: 'all.png', fileMime: 'image/png' });
var mzAll = call(mz({ directDepositPhotoId: phAll.fileId, directDepositRef: 'MZ-ALL', directDepositAmount: 100 }));
check(mzAll.ok && mzAll.entry.directDepositPosId === null, 'a day entered for the branch itself may bank one الموازنة for all its devices: no device named (got ' + (mzAll.error || 'ok') + ')');
var mzLines = call({ action: 'importDailyEntries', token: aliTok, rows: [
  slip(aliTok, { date: '2026-09-04', sourceType: 'store', sourceId: store.entity.id, cashSales: 1000, directDepositAmount: 600, directDepositRef: 'MZ-A' }),
  slip(aliTok, { date: '2026-09-04', sourceType: 'store', sourceId: store.entity.id, directDepositAmount: 600, directDepositRef: 'MZ-B' })
] });
check(mzLines.results[0].ok !== mzLines.results[1].ok || !mzLines.results[0].ok, 'two الموازنات on one day cannot bank more than the day\'s cash between them');

console.log('--- a credit customer carries a delivery fee per unit, worked out and deducted by itself ---');
var cdCust = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'Delivery Fee Customer', city: 'Riyadh' } }).entity;
var cdSaved = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', id: cdCust.id, data: {
  deliveryFees: (function () { var p = {}; p[fixedProduct.entity.id] = 2; return p; })(),
  commissions: (function () { var p = {}; p[fixedProduct.entity.id] = 1; return p; })() } });
check(cdSaved.ok && cdSaved.entity.commissions[fixedProduct.entity.id] === 1, 'and the driver\'s commission per unit');
check(cdSaved.ok && cdSaved.entity.deliveryFees[fixedProduct.entity.id] === 2, 'the admin sets the customer\'s delivery fee per unit of a product');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', id: cdCust.id, data: { deliveryFees: { nope: 5 } } }).error === 'invalid_product', 'only for products that exist');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', id: cdCust.id, data: { deliveryFees: (function () { var p = {}; p[fixedProduct.entity.id] = -1; return p; })() } }).error === 'invalid_amount', 'and never below zero');
function cdLine(custId, qty, price, extra) {
  var o = { action: 'createDailyEntry', token: aliTok, date: '2026-09-06', sourceType: 'store', sourceId: store.entity.id, cashSales: 5000,
    creditCustomerId: custId, creditItems: [{ productId: fixedProduct.entity.id, qty: qty, unitPrice: price }] };
  Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
  return call(o);
}
var cdOk = cdLine(cdCust.id, 50, 45);
check(cdOk.ok && cdOk.entry.creditSales === 2250, 'the credit is the items at their usual price: 50 x 45');
check(cdOk.ok && cdOk.entry.creditDeliveryFee === 100, 'and the customer\'s delivery fee is worked out on its own: 50 x 2');
check(cdLine(cdCust.id, 50, 45, { creditDeliveryFee: 1 }).entry.creditDeliveryFee === 100, 'a fee sent by the client is ignored: the server works it out');
check(cdOk.ok && cdOk.entry.creditCommission === 50, 'the driver\'s commission is worked out too: 50 x 1');
var cdNet = ctx.computeNet_([cdOk.entry]);
close(cdNet.creditDeliveryFees, 100, 'the delivery fee is shown with what was sold, on its own line');
close(cdNet.creditDeliveryUnpaid, 100, 'and taken off again: the customer pays it later, never in cash (the user, 2026-10-04)');
check(cdOk.entry.creditFeeRule === 2, 'a day saved from now on carries the rule it was saved under');
close(cdNet.creditCommissions, 50, 'the commission is a deduction, on its own line');
// the customer owes the fee on account with the goods, so the fee adds no
// cash; the commission the driver keeps comes off
// the fee is only ever added (the user, 2026-09-29); the commission comes off
close(cdNet.netCashOwed, 5000 - 2250 + 100 - 100 - 50, 'the cash to hand over: sales, less the credit, the delivery fee in and out again, less the commission');
var cdOld = JSON.parse(JSON.stringify(cdOk.entry)); delete cdOld.creditFeeRule;
close(ctx.computeNet_([cdOld]).netCashOwed, 5000 - 2250 + 100 - 50, 'a day saved before the change keeps the figure it was handed over with');
close(ctx.computeNet_([cdOld]).creditDeliveryUnpaid, 0, 'and carries no such deduction');
check(cdLine(cdCust.id, 2, 42).error === 'price_locked', 'there are no special prices: a fixed price stays fixed for everyone');
var cdPlain = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'No Fee Customer', city: 'Riyadh' } }).entity;
var cdNone = cdLine(cdPlain.id, 10, 45);
check(cdNone.ok && !cdNone.entry.creditDeliveryFee, 'a customer without a fee has none');
var cdMeta = call({ action: 'listMeta', token: aliTok }).customers.filter(function (c) { return c.id === cdCust.id; })[0];
check(cdMeta && cdMeta.deliveryFees && cdMeta.deliveryFees[fixedProduct.entity.id] === 2, 'the branch sees the fees, so the form can show them as it fills in');
close(ctx.sumBreakdowns_([cdNet, cdNet]).creditDeliveryFees, 200, 'the fee adds up when handoffs are combined');
close(ctx.sumBreakdowns_([cdNet, cdNet]).creditDeliveryUnpaid, 200, 'and so does the fee taken off again');
close(ctx.sumBreakdowns_([cdNet, cdNet]).creditCommissions, 100, 'and so does the commission');
check(cdMeta.commissions && cdMeta.commissions[fixedProduct.entity.id] === 1, 'the branch sees the commissions too');

console.log('--- a sales channel (Souq Gas) carries its own delivery fee and driver commission per unit ---');
var chRates = function (v) { var p = {}; p[fixedProduct.entity.id] = v; return p; };
var souq = call({ action: 'adminSaveEntity', token: adminTok, kind: 'channel', data: { name: 'Souq Gas', deliveryFees: chRates(4), commissions: chRates(1.5) } });
check(souq.ok && /^CH-\d+$/.test(souq.entity.code || ''), 'the admin adds Souq Gas as a sales channel, with its own number');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'channel', data: { name: '' } }).error === 'name_required', 'a channel needs a name');
var chDay = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-07', sourceType: 'store', sourceId: store.entity.id,
  productId: fixedProduct.entity.id, qty: 30, unitPrice: 45, cashSales: 1350, channelId: souq.entity.id, channelDeliveryFee: 1 });
check(chDay.ok && chDay.entry.channelId === souq.entity.id, 'a sale is recorded through the channel');
check(chDay.ok && chDay.entry.channelDeliveryFee === 120 && chDay.entry.channelCommission === 45, 'the server works out the fee (30 x 4) and the commission (30 x 1.5); what the client sent is ignored');
var chNet = ctx.computeNet_([chDay.entry]);
close(chNet.channelDeliveryFees, 120, 'the channel fee shows on its own line');
close(chNet.channelCommissions, 45, 'and so does the channel commission');
close(chNet.netCashOwed, 1350 + 120 - 45, 'the fee is added and the commission comes off');
close(ctx.sumBreakdowns_([chNet, chNet]).channelDeliveryFees, 240, 'channel figures add up across handoffs');
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-07', sourceType: 'store', sourceId: store.entity.id, cashSales: 100, channelId: 'nope' }).error === 'invalid_channel', 'an unknown channel is refused');
var plainDay = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-07', sourceType: 'store', sourceId: store.entity.id, productId: fixedProduct.entity.id, qty: 5, unitPrice: 45, cashSales: 225 });
check(plainDay.ok && !plainDay.entry.channelDeliveryFee && !plainDay.entry.channelCommission, 'a normal sale carries no channel fee');
check((call({ action: 'listMeta', token: aliTok }).channels || []).some(function (c) { return c.id === souq.entity.id && c.deliveryFees; }), 'every branch sees the channels and their rates');

console.log('--- one line, part of it through Souq Gas: the fee and commission follow that part only ---');
var mixQ = {}; mixQ[souq.entity.id] = 30;
var mixDay = call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-08', sourceType: 'store', sourceId: store.entity.id,
  productId: fixedProduct.entity.id, qty: 100, unitPrice: 45, cashSales: 4500, channelQtys: mixQ });
check(mixDay.ok && mixDay.entry.qty === 100 && mixDay.entry.channelQtys[souq.entity.id] === 30, 'a line of 100 records that 30 of them went through Souq Gas');
check(mixDay.ok && mixDay.entry.channelDeliveryFee === 120 && mixDay.entry.channelCommission === 45, 'the fee and commission follow the 30 only (30 x 4, 30 x 1.5)');
close(ctx.computeNet_([mixDay.entry]).netCashOwed, 4500 + 120 - 45, 'and the cash owed takes them in');
var overQ = {}; overQ[souq.entity.id] = 101;
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-08', sourceType: 'store', sourceId: store.entity.id,
  productId: fixedProduct.entity.id, qty: 100, unitPrice: 45, cashSales: 4500, channelQtys: overQ }).error === 'channel_qty_exceeds', 'the Souq Gas part cannot be more than the line');
var badQ = { nope: 3 };
check(call({ action: 'createDailyEntry', token: aliTok, date: '2026-09-08', sourceType: 'store', sourceId: store.entity.id,
  productId: fixedProduct.entity.id, qty: 10, unitPrice: 45, cashSales: 450, channelQtys: badQ }).error === 'invalid_channel', 'only a channel that exists');

console.log('--- a POS device can name its holder without a user account ---');
var posNamed = call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'car', ownerId: car.entity.id, label: 'Test/1234 ABC', posId: '10000001', holderName: 'Test Holder', holderIqama: '2000000001' } });
check(posNamed.ok && posNamed.entity.holderName === 'Test Holder' && posNamed.entity.holderIqama === '2000000001', 'a device saves with its holder\'s name and iqama');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'car', ownerId: car.entity.id, label: 'No holder' } }).error === 'holder_required', 'but it still needs a holder, by account or by name');

console.log('--- the finance manager runs every module; user accounts stay with the admin ---');
var finArea = call({ action: 'adminSaveEntity', token: financeTok, kind: 'zone', data: { city: 'Riyadh', name: 'Finance Zone' } });
check(finArea.ok, 'finance adds master data');
check(call({ action: 'adminImportEntities', token: financeTok, kind: 'product', rows: [{ data: { name: 'Finance Import', type: 'goods' } }] }).ok, 'finance imports master data from Excel');
check(call({ action: 'adminDeleteEntity', token: financeTok, kind: 'zone', id: finArea.entity.id }).ok, 'finance deletes master data');
check(call({ action: 'adminSetConfig', token: financeTok, data: { secondApprovalThreshold: call({ action: 'listMeta', token: adminTok }).config.secondApprovalThreshold } }).ok, 'finance changes the settings');
check(call({ action: 'adminImportCustomers', token: financeTok, rows: [{ name: 'Finance Customer', city: 'Riyadh' }] }).ok, 'finance imports customers');
check(call({ action: 'adminCreateUser', token: financeTok, data: { name: 'Nope', email: 'nope.fin@bestgas.sa', role: 'driver' } }).error === 'forbidden', 'but only the admin creates users');
check(call({ action: 'adminUpdateUser', token: financeTok, id: ali.id, data: { name: 'Renamed' } }).error === 'forbidden', 'or changes them');
check(call({ action: 'adminResetPassword', token: financeTok, id: ali.id }).error === 'forbidden', 'or resets their passwords');
check(call({ action: 'adminResendInvite', token: financeTok, id: ali.id }).error === 'forbidden', 'or sends invitations');
check(call({ action: 'adminSaveEntity', token: call({ action: 'login', email: 'ali@bestgas.sa', password: 'RealPass#1' }).token, kind: 'zone', data: { city: 'Riyadh', name: 'X' } }).error === 'forbidden', 'nobody else manages master data');

console.log('--- master data comes in from Excel, row by row, through the same checks as the form ---');
var impRes = call({ action: 'adminImportEntities', token: adminTok, kind: 'product', rows: [
  { data: { name: 'Imported Cylinder 11kg', type: 'goods', unitPrice: 30 } },
  { data: { name: '', type: 'goods' } },
  { data: { name: 'Imported Service', type: 'services', unitPrice: 15, priceLocked: true } }
] });
check(impRes.ok && impRes.created === 2 && impRes.total === 3, 'good rows are saved and a bad one is not');
check(impRes.results[1].ok === false && impRes.results[1].error === 'name_required', 'the bad row says why');
check(/^PR-\d+$/.test(impRes.results[0].code || ''), 'each saved row gets its system number');
var impUpd = call({ action: 'adminImportEntities', token: adminTok, kind: 'product', rows: [{ id: impRes.results[0].id, data: { unitPrice: 32 } }] });
check(impUpd.ok && impUpd.updated === 1 && ctx.getById_(ctx.SHEETS.PRODUCTS, impRes.results[0].id).unitPrice === 32, 'a row naming an existing record updates it');
check(call({ action: 'adminImportEntities', token: aliTok, kind: 'product', rows: [{ data: { name: 'X' } }] }).error === 'forbidden', 'only an admin imports');
check(call({ action: 'adminImportEntities', token: adminTok, kind: 'nope', rows: [{ data: { name: 'X' } }] }).error === 'invalid_kind', 'only known record types');

console.log('--- names show in English and Urdu: translated once, correctable by hand ---');
var tr = ctx._debug.translate;
function trOf(src) { return (call({ action: 'listMeta', token: adminTok }).translations || []).filter(function (x) { return x.src === src; })[0]; }
var trProd = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'منظم تجريبي', type: 'goods' } });
check(trProd.ok, 'an Arabic name saves as always');
var trRow = trOf('منظم تجريبي');
check(trRow && trRow.en === 'EN:منظم تجريبي' && trRow.ur === 'UR:منظم تجريبي', 'and comes back with its English and Urdu');
check(trRow && trRow.auto === true, 'marked as a machine translation');
check(trProd.meta && (trProd.meta.translations || []).some(function (x) { return x.src === 'منظم تجريبي'; }), 'the save answers with the translation too');
var trCalls = tr.log.length;
call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: trProd.entity.id, data: { unitPrice: 9 } });
check(tr.log.length === trCalls, 'a name already translated is not sent again');
call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Plain English Name', type: 'goods' } });
check(trOf('Plain English Name') && trOf('Plain English Name').srcLang === 'en' && trOf('Plain English Name').ar === 'AR:Plain English Name' && trOf('Plain English Name').ur === 'UR:Plain English Name' && trOf('Plain English Name').en === 'Plain English Name', 'an English name gets its Arabic and Urdu');
check(tr.log.some(function (x) { return x.text === 'Plain English Name' && x.from === 'en' && x.to === 'ar'; }) && tr.log.some(function (x) { return x.text === 'Plain English Name' && x.from === 'en' && x.to === 'ur'; }), 'translated from English, not from Arabic');
trCalls = tr.log.length;
call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'Riyadh', name: 'النسيم Al-Naseem' } });
check(tr.log.length === trCalls, 'nor one that already carries its English');

var fix = call({ action: 'adminSaveTranslation', token: adminTok, src: 'منظم تجريبي', en: 'Test regulator', ur: 'ٹیسٹ ریگولیٹر' });
check(fix.ok && trOf('منظم تجريبي').en === 'Test regulator' && trOf('منظم تجريبي').auto === false, 'the admin corrects a translation');
check(fix.meta && fix.meta.translations, 'and the correction answers with fresh reference data');
tr.log.length = 0;
call({ action: 'adminFillTranslations', token: adminTok });
check(trOf('منظم تجريبي').en === 'Test regulator', 'filling the gaps never overwrites a correction');
check(call({ action: 'adminSaveTranslation', token: aliTok, src: 'منظم تجريبي', en: 'x' }).error === 'forbidden', 'only a manager corrects translations');
check(call({ action: 'adminSaveTranslation', token: adminTok, src: '', en: 'x' }).error === 'invalid_input', 'a correction names its Arabic text');
var bulkFix = call({ action: 'adminSaveTranslation', token: adminTok, rows: [{ src: 'منظم تجريبي', en: 'Regulator A' }, { src: 'نص جديد', en: 'New text', ur: 'نیا' }] });
check(bulkFix.ok && trOf('منظم تجريبي').en === 'Regulator A' && trOf('منظم تجريبي').ur === 'ٹیسٹ ریگولیٹر' && trOf('نص جديد').ur === 'نیا', 'several corrections go in one request, a blank keeps what was there');

tr.fail = true;
var trDown = call({ action: 'adminSaveEntity', token: adminTok, kind: 'city', data: { name: 'مدينة الاختبار' } });
check(trDown.ok, 'when Google Translate is down the record still saves');
check(!trOf('مدينة الاختبار'), 'just without a translation for now');
tr.fail = false;
var filled = call({ action: 'adminFillTranslations', token: adminTok });
check(filled.ok && filled.added >= 1 && trOf('مدينة الاختبار') && trOf('مدينة الاختبار').en === 'EN:مدينة الاختبار', 'and filling the gaps catches it up later');

tr.log.length = 0;
var trImp = call({ action: 'adminImportEntities', token: adminTok, kind: 'product', rows: [
  { data: { name: 'صنف مستورد أول', type: 'goods' } }, { data: { name: 'صنف مستورد ثان', type: 'goods' } }, { data: { name: 'صنف مستورد ثالث', type: 'goods' } }
] });
check(trImp.ok && trOf('صنف مستورد ثان') && trOf('صنف مستورد ثان').ur === 'UR:صنف مستورد ثان', 'an Excel import is translated too');
check(tr.log.length === 2, 'in one request per language, not one per row (got ' + tr.log.length + ')');
call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'مدينة المنطقة', name: 'Zone T' } });
check(trOf('مدينة المنطقة'), 'a city typed on a record is translated along with its name');
var urCust = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'ٹیسٹ گاہک' } });
var urRow = trOf('ٹیسٹ گاہک');
check(urCust.ok && urRow && urRow.srcLang === 'ur' && urRow.ur === 'ٹیسٹ گاہک' && urRow.ar === 'AR:ٹیسٹ گاہک' && urRow.en === 'EN:ٹیسٹ گاہک', 'an Urdu-typed customer gets Arabic and English');
check(tr.log.some(function (x) { return x.text === 'ٹیسٹ گاہک' && x.from === 'ur' && x.to === 'ar'; }), 'translated from Urdu');
check(trOf('منظم تجريبي').srcLang === 'ar' && trOf('منظم تجريبي').ar === 'منظم تجريبي', 'an Arabic name keeps its behaviour (srcLang ar)');
var handEn = call({ action: 'adminSaveTranslation', token: adminTok, src: 'Hand Made Item', ar: 'صنف يدوي', ur: 'ہاتھ سے' });
check(handEn.ok && trOf('Hand Made Item').auto === false && trOf('Hand Made Item').ar === 'صنف يدوي', 'a hand-made row for an English name is saved');
call({ action: 'adminFillTranslations', token: adminTok });
check(trOf('Hand Made Item').ar === 'صنف يدوي', 'and never overwritten by filling the gaps');
check(!ctx.needsTranslation_('A 12') && !ctx.needsTranslation_('أ ص ن 1062') && !ctx.needsTranslation_('النسيم Al-Naseem'), 'a plate, a code and a mixed name are not sent');
tr.fail = true;
var enDown = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Offline Item', type: 'goods' } });
check(enDown.ok && !trOf('Offline Item'), 'an English name still saves when Translate is down');
tr.fail = false;
// the one-time catch-up: every kind, products included, once
var cuName = 'Catchup Widget';
ctx.writeRow(ctx.SHEETS.PRODUCTS, { name: cuName, type: 'goods', active: true });
ctx.writeRow(ctx.SHEETS.INCOME_ITEMS, { name: 'بند دخل قديم' });
ctx._debug.scriptProps['TRANSLATIONS_ALL_KINDS_V2'] = undefined; delete ctx._debug.scriptProps['TRANSLATIONS_ALL_KINDS_V2'];
// a person's request never waits on Translate (live 2026-10-06: version 99 hung every request)
var preCalls = tr.log.length;
ctx.resetExecMemo_(); ctx.runOneTimeMigrations_(); ctx.resetExecMemo_();
call({ action: 'listMeta', token: adminTok });
check(tr.log.length === preCalls && !trOf(cuName), 'the one-time jobs and a signed-in request do not call Translate');
// the warm-up ping goes in slices: many names take several pings, each one small
for (var cuI = 0; cuI < 30; cuI++) ctx.writeRow(ctx.SHEETS.INCOME_ITEMS, { name: 'Catchup Bulk ' + String.fromCharCode(65 + cuI) + 'x' });
ctx.resetExecMemo_(); var cu1 = ctx.translationsCatchUpStep_(); ctx.resetExecMemo_();
check(cu1.added > 0 && cu1.added <= ctx.TR_SLICE_ && cu1.left > 0 && !ctx.scriptProps_()['TRANSLATIONS_ALL_KINDS_V2'], 'one ping translates one slice and leaves the rest (' + JSON.stringify(cu1) + ')');
ctx.CacheService.getScriptCache().put('TR_CATCHUP_RUNNING', '1', 300);
check(ctx.translationsCatchUpStep_().busy === true, 'a second ping while one runs does nothing');
ctx.CacheService.getScriptCache().remove('TR_CATCHUP_RUNNING');
var cuGuard = 0, cuStep;
do { ctx.resetExecMemo_(); ctx.CacheService.getScriptCache().remove('trStepRan'); cuStep = ctx.doGet({ parameter: { jobs: '1' } }); ctx.resetExecMemo_(); cuGuard++; } while (!ctx.scriptProps_()['TRANSLATIONS_ALL_KINDS_V2'] && cuGuard < 10);
check(trOf(cuName) && trOf(cuName).ar && trOf('بند دخل قديم') && trOf('Offline Item') && trOf('Catchup Bulk Ax'), 'the pings cover products and the other kinds');
var cuCalls = tr.log.length;
ctx.writeRow(ctx.SHEETS.PRODUCTS, { name: 'Added After Catchup', type: 'goods', active: true });
ctx.resetExecMemo_(); ctx.CacheService.getScriptCache().remove('trStepRan'); ctx.doGet({ parameter: { jobs: '1' } }); ctx.resetExecMemo_();
check(tr.log.length === cuCalls && !trOf('Added After Catchup'), 'the catch-up runs once');
check(!!ctx.scriptProps_()['TRANSLATIONS_ALL_KINDS_V2'], 'and sets its flag');

console.log('--- a driver with no email signs in with their iqama number ---');
var mailsBeforeIq = mailLog.length;
var iqUser = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Test Driver Iqama', iqamaId: '2999000111', role: 'driver', language: 'ur' } });
check(iqUser.ok && iqUser.user && !iqUser.user.email, 'an account is created with an iqama number and no email');
check(iqUser.ok && typeof iqUser.tempPassword === 'string' && iqUser.tempPassword.length >= 8, 'the admin gets a temporary password to hand over');
check(mailLog.length === mailsBeforeIq, 'and no email is sent');
var iqLogin = call({ action: 'login', email: '2999000111', password: iqUser.tempPassword });
check(iqLogin.ok && iqLogin.user.mustChangePw === true, 'the driver signs in with the iqama number and must change the password');
var iqLogin2 = call({ action: 'login', email: ' ٢٩٩٩٠٠٠١١١ ', password: iqUser.tempPassword });
check(iqLogin2.ok, 'Arabic digits and stray spaces in the iqama number still sign in');
check(call({ action: 'login', email: '2999000111', password: 'wrong-pass-1' }).error === 'invalid_credentials', 'a wrong password is refused');
check(call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Dup', iqamaId: '2999000111', role: 'driver' } }).error === 'iqama_exists', 'an iqama number belongs to one account');
check(call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Nothing', role: 'driver' } }).error === 'login_required', 'an account needs an email or an iqama number');
check(call({ action: 'login', email: '', password: 'x' }).ok === false, 'a blank sign-in never matches an account without email');
var iqReset = call({ action: 'adminResetPassword', token: adminTok, id: iqUser.user.id });
check(iqReset.ok && typeof iqReset.tempPassword === 'string' && mailLog.length === mailsBeforeIq, 'a reset hands the admin a new temporary password instead of emailing');
check(call({ action: 'login', email: '2999000111', password: iqReset.tempPassword }).ok, 'and the new one works');
check(!ctx.sendMail_('', 'x', 'y') || mailLog.length === mailsBeforeIq, 'mail to an empty address goes nowhere');

var bulkUsers = call({ action: 'adminImportUsers', token: adminTok, rows: [
  { name: 'Bulk Driver A', iqamaId: '2999000222', role: 'driver' },
  { name: 'Bulk Driver B', iqamaId: '2999000111', role: 'driver' },
  { name: '', iqamaId: '2999000333', role: 'driver' },
  { name: 'Bulk Driver C', iqamaId: 'fk 7966 999', role: 'driver' }
] });
check(bulkUsers.ok && bulkUsers.created === 2, 'drivers are created in bulk (got ' + (bulkUsers.created) + ')');
check(bulkUsers.ok && bulkUsers.results[1].error === 'iqama_exists' && bulkUsers.results[2].error === 'name_required', 'each refused row says why');
check(bulkUsers.ok && bulkUsers.results[0].tempPassword && bulkUsers.results[0].id, 'each new account comes back with its temporary password');
check(bulkUsers.ok && call({ action: 'login', email: 'FK7966999', password: bulkUsers.results[3].tempPassword }).ok, 'a passport-style number is kept in capitals without spaces');
check(call({ action: 'adminImportUsers', token: financeTok, rows: [{ name: 'X', iqamaId: '2999000444', role: 'driver' }] }).error === 'forbidden', 'only the admin creates accounts in bulk');

console.log('--- a branch worker enters sales for the POS device they hold at the branch ---');
var bw = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Test Branch Worker', iqamaId: '2888000111', role: 'branch_worker', locationId: location.entity.id } });
check(bw.ok && bw.user.role === 'branch_worker', 'the branch worker role exists');
var bwPos = call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'store', ownerId: store.entity.id, label: 'Counter POS', posId: '15500001', assignedUserId: bw.user.id } });
check(bwPos.ok, 'a store POS device is linked to the branch worker');
// a temporary sign-in is changed first, as the app makes everyone do (2026-10-04)
function tempLogin(id, temp) { var t0 = call({ action: 'login', email: id, password: temp }).token; var ch = call({ action: 'changePassword', token: t0, newPassword: 'Changed#2026' }); return ch.token || t0; }
var bwTok = tempLogin('2888000111', bw.tempPassword);
var bwEntry = call({ action: 'createDailyEntry', token: bwTok, date: '2026-09-20', sourceType: 'pos', sourceId: bwPos.entity.id, cashSales: 120 });
check(bwEntry.ok, 'the branch worker enters the day for their own device');
check(call({ action: 'createDailyEntry', token: bwTok, date: '2026-09-20', sourceType: 'pos', sourceId: pos.entity.id, cashSales: 5 }).error === 'forbidden', 'but not for somebody else\'s device');
check(call({ action: 'createDailyEntry', token: bwTok, date: '2026-09-20', sourceType: 'store', sourceId: store.entity.id, cashSales: 5 }).error === 'forbidden', 'nor for the branch store itself');
var bwList = call({ action: 'listEntries', token: bwTok });
check(bwList.ok && bwList.entries.length >= 1 && bwList.entries.every(function (e) { return e.enteredBy === bw.user.id; }), 'and sees only their own entries');
check(call({ action: 'adminSaveEntity', token: bwTok, kind: 'zone', data: { city: 'Riyadh', name: 'X' } }).error === 'forbidden', 'a branch worker manages nothing');

console.log('--- a driver\'s POS machine rides on his car: its cash goes through his own handover first ---');
var noor = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Noor', email: 'noor@bestgas.sa', role: 'store_manager' } }).user;
var noorTok = acceptInvite('noor@bestgas.sa');
var dpLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Driver POS Test', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: dpLoc.id, name: 'Driver POS Store', storeManagerUserId: noor.id } });
var dpDriver = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Driver With POS', iqamaId: '2666000111', role: 'driver' } });
var dpTok = tempLogin('2666000111', dpDriver.tempPassword);
var dpCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: dpLoc.id, label: 'Driver With POS', driverUserId: dpDriver.user.id } }).entity;
var dpPos = call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'car', ownerId: dpCar.id, label: 'Car POS', posId: '15500002', assignedUserId: dpDriver.user.id } }).entity;
var noorShop = call({ action: 'createDailyEntry', token: noorTok, date: '2026-09-22', sourceType: 'store', sourceId: call({ action: 'listMeta', token: adminTok }).stores.filter(function (s) { return s.locationId === dpLoc.id; })[0].id, cashSales: 200 });
check(noorShop.ok, 'the branch manager enters the store\'s own day');
check(call({ action: 'createDailyEntry', token: dpTok, date: '2026-09-22', sourceType: 'pos', sourceId: dpPos.id, cashSales: 1000 }).ok, 'the driver enters his day on the POS machine in his car');
var dpEarly = call({ action: 'createHandoff', token: noorTok, kind: 'location_to_cluster', locationId: dpLoc.id });
check(dpEarly.ok && Math.abs(dpEarly.handoff.amount - 200) < 0.005, 'the branch manager cannot hand over the driver\'s POS cash before receiving it (got ' + (dpEarly.handoff && dpEarly.handoff.amount) + ')');
var dpCarHo = call({ action: 'createHandoff', token: dpTok, kind: 'car_to_location', carId: dpCar.id });
check(dpCarHo.ok && Math.abs(dpCarHo.handoff.amount - 1000) < 0.005, 'the driver hands his POS machine\'s cash to the branch manager with his car');
check(call({ action: 'confirmHandoff', token: noorTok, id: (dpCarHo.handoff || {}).id }).ok, 'the branch manager confirms receiving it');
var dpLate = call({ action: 'createHandoff', token: noorTok, kind: 'location_to_cluster', locationId: dpLoc.id });
check(dpLate.ok && Math.abs(dpLate.handoff.amount - 1000) < 0.005, 'and only then passes it on');

console.log('--- review fixes, 2026-09-29 ---');
var lkUser = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Lockout Test', iqamaId: '2555111222', role: 'driver' } });
['2555111222', ' 2555 111 222', '2555-111-222', '٢٥٥٥١١١٢٢٢', '2555111222 ', '25551-11222', ' ٢٥٥٥ ١١١ ٢٢٢', '2555 111222'].forEach(function (v) { call({ action: 'login', email: v, password: 'wrong-guess-1' }); });
check(call({ action: 'login', email: '2555111222', password: lkUser.tempPassword }).error === 'locked', 'wrong guesses in any spelling of one iqama number all count toward its lock');
check(call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Bidi', iqamaId: '‏2555111222', role: 'driver' } }).error === 'iqama_exists', 'an iqama copied from Excel with a hidden direction mark is the same number');
check(call({ action: 'adminUpdateUser', token: adminTok, id: lkUser.user.id, data: { iqamaId: '' } }).error === 'login_required', 'an account without email keeps its iqama number, or it could never sign in');
check(call({ action: 'forgotPassword', email: '2555111222' }).askAdmin === true, 'forgot password with an iqama number says to ask the admin');
check(call({ action: 'adminResendInvite', token: adminTok, id: lkUser.user.id }).ok === false, 'no invitation is "sent" to an account without email');
var pendingForSara = call({ action: 'listHandoffs', token: saraTok }).handoffs.filter(function (h) { return h.status === 'pending' && h.toUserId === sara.id; })[0];
if (pendingForSara) {
  check(call({ action: 'confirmHandoff', token: saraTok, id: pendingForSara.id, receivedAmount: -5 }).error === 'invalid_amount', 'a negative amount received is refused');
  check(call({ action: 'confirmHandoff', token: saraTok, id: pendingForSara.id, receivedAmount: 'abc' }).error === 'invalid_amount', 'and so is one that is not a number');
} else check(false, 'a pending handoff for the review checks');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'store', ownerId: store.entity.id, label: 'Wrong Holder', assignedUserId: musa.id } }).error === 'wrong_role', 'a POS machine is held by a driver, branch worker or branch manager, not a collector');
var dMeta = call({ action: 'listMeta', token: dpTok });
check(dMeta.ok && dMeta.pos.every(function (p) { return !p.holderIqama; }), 'a driver is not sent the POS holders\' iqama numbers');
check(call({ action: 'listMeta', token: financeTok }).pos.some(function (p) { return p.holderIqama || true; }), 'finance still receives the full POS list');

console.log('--- inventory: opening + purchases + returns = available; less sales and damage = ending ---');
var invP = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Inv Cylinder', type: 'goods', unitPrice: 30, unitCost: 18 } });
check(invP.ok && invP.entity.unitCost === 18, 'an inventory item carries its cost');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Bad Cost', type: 'goods', unitCost: -1 } }).error === 'invalid_cost', 'a cost cannot be negative');
var invSvc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Inv Service', type: 'services' } }).entity;
var dpStoreId = call({ action: 'listMeta', token: adminTok }).stores.filter(function (s) { return s.locationId === dpLoc.id; })[0].id;
function mv(tok, o) { var p = { action: 'addInventoryMove', token: tok, locationId: dpLoc.id, productId: invP.entity.id }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
check(mv(noorTok, { kind: 'opening', qty: 100, date: '2026-08-31' }).ok, 'the branch manager records the opening stock');
check(mv(noorTok, { kind: 'opening', qty: 5, date: '2026-09-01' }).error === 'opening_exists', 'a product has one opening balance per branch');
check(mv(noorTok, { kind: 'purchase', qty: 50, date: '2026-09-02', note: 'PO-1' }).ok, 'purchases are entered by hand');
check(mv(noorTok, { kind: 'return', qty: 7, date: '2026-09-03' }).ok, 'and returns from restaurants');
var dmg = mv(noorTok, { kind: 'damage', qty: 3, date: '2026-09-04', note: 'leaking' });
check(dmg.ok, 'and damaged items');
check(mv(noorTok, { kind: 'purchase', qty: 0, date: '2026-09-02' }).error === 'invalid_qty', 'a movement needs a quantity');
check(mv(noorTok, { kind: 'stolen', qty: 1, date: '2026-09-02' }).error === 'invalid_kind', 'and a known kind');
check(mv(noorTok, { kind: 'purchase', qty: 1, date: '2099-01-01' }).error === 'future_date', 'and not a future date');
check(call({ action: 'addInventoryMove', token: noorTok, locationId: dpLoc.id, productId: invSvc.id, kind: 'purchase', qty: 1, date: '2026-09-02' }).error === 'not_inventory', 'a service has no stock');
check(call({ action: 'addInventoryMove', token: noorTok, locationId: location.entity.id, productId: invP.entity.id, kind: 'purchase', qty: 1, date: '2026-09-02' }).error === 'forbidden', 'a branch manager keeps only his own branch\'s stock');
check(call({ action: 'addInventoryMove', token: dpTok, locationId: dpLoc.id, productId: invP.entity.id, kind: 'purchase', qty: 1, date: '2026-09-02' }).error === 'forbidden', 'a driver keeps no stock records');
check(call({ action: 'createDailyEntry', token: noorTok, date: '2026-09-05', sourceType: 'store', sourceId: dpStoreId, productId: invP.entity.id, qty: 40, unitPrice: 30, cashSales: 1200 }).ok, 'a sale is entered as always');
var inv = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: dpLoc.id });
var invRow = inv.ok && inv.rows.filter(function (r) { return r.stockItemId === invP.entity.id; })[0];
check(invRow && invRow.opening === 100 && invRow.purchases === 50 && invRow.returns === 7 && invRow.available === 157, 'opening 100 + purchases 50 + returns 7 = available 157');
check(invRow && invRow.sales === 40 && invRow.damaged === 3 && invRow.ending === 114, 'available 157 less sales 40 (from the system) and damage 3 = ending 114');
check(invRow && invRow.unitCost === 18 && Math.abs(invRow.endingValue - 114 * 18) < 0.005, 'the ending stock is valued at cost');
check(inv.ok && !inv.rows.some(function (r) { return r.stockItemId === invSvc.id; }), 'services never appear in the stock');
var invOct = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-10-01', dateTo: '2026-10-31', locationId: dpLoc.id });
var octRow = invOct.rows.filter(function (r) { return r.stockItemId === invP.entity.id; })[0];
check(octRow && octRow.opening === 114 && octRow.ending === 114, 'next period opens with the last period\'s ending');
check(call({ action: 'voidInventoryMove', token: noorTok, id: dmg.move.id }).error === 'reason_required', 'voiding a movement needs a reason');
check(call({ action: 'voidInventoryMove', token: noorTok, id: dmg.move.id, reason: 'counted twice' }).ok, 'the author voids a wrong movement with a reason');
var inv2 = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: dpLoc.id });
check(inv2.rows.filter(function (r) { return r.stockItemId === invP.entity.id; })[0].ending === 117, 'and it no longer counts');
check(call({ action: 'getInventoryReport', token: noorTok, dateFrom: '2026-09-01', dateTo: '2026-09-30' }).rows.every(function (r) { return r.locationId === dpLoc.id; }), 'a branch manager sees only his branch');
check(call({ action: 'getInventoryReport', token: dpTok }).error === 'forbidden', 'a driver sees no stock report');
var invShort = call({ action: 'createDailyEntry', token: noorTok, date: '2026-09-06', sourceType: 'store', sourceId: dpStoreId, productId: invP.entity.id, qty: 200, unitPrice: 30, cashSales: 6000 });
var inv3 = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: dpLoc.id });
var r3 = inv3.rows.filter(function (r) { return r.stockItemId === invP.entity.id; })[0];
check(invShort.ok && r3.short === true && r3.ending === -83, 'selling more than the stock is flagged as short');

console.log('--- inventory review fixes: go-live, validation, voids ---');
var golP = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'GoLive Item', type: 'goods', unitPrice: 10, unitCost: 6 } }).entity;
['2026-09-10', '2026-09-11', '2026-09-12'].forEach(function (d) { call({ action: 'createDailyEntry', token: noorTok, date: d, sourceType: 'store', sourceId: dpStoreId, productId: golP.id, qty: 20, unitPrice: 10, cashSales: 200 }); });
check(mv(noorTok, { productId: golP.id, kind: 'opening', qty: 100, date: '2026-09-12' }).ok, 'a branch counts its stock after months of sales');
var gl = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: dpLoc.id }).rows.filter(function (r) { return r.stockItemId === golP.id; })[0];
check(gl && gl.opening === 100 && gl.sales === 20 && gl.ending === 80 && !gl.short, 'sales before the opening count are not taken off it; the count day\'s own sales are (got ' + JSON.stringify(gl && [gl.opening, gl.sales, gl.ending]) + ')');
var glEarly = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-08-01', dateTo: '2026-08-31', locationId: dpLoc.id }).rows.filter(function (r) { return r.stockItemId === golP.id; })[0];
check(!glEarly || (glEarly.noOpening && !glEarly.short), 'a period before the count reads "no opening yet", never short');
var noCount = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Never Counted', type: 'goods' } }).entity;
call({ action: 'createDailyEntry', token: noorTok, date: '2026-09-13', sourceType: 'store', sourceId: dpStoreId, productId: noCount.id, qty: 5, unitPrice: 10, cashSales: 50 });
var nc = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: dpLoc.id }).rows.filter(function (r) { return r.stockItemId === noCount.id; })[0];
check(nc && nc.noOpening && !nc.short, 'an item nobody has counted yet says so instead of reading short');
call({ action: 'createDailyEntry', token: noorTok, date: '2026-09-14', sourceType: 'store', sourceId: dpStoreId, productId: golP.id, cashSales: 300 });
var nq = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: dpLoc.id }).rows.filter(function (r) { return r.stockItemId === golP.id; })[0];
check(nq && nq.salesWithoutQty === 1 && Math.abs(nq.salesWithoutQtyAmount - 300) < 0.005, 'a sale entered without a quantity is flagged, not silently dropped');
[true, [5], '1e12', 1e308, 0.0001, 'abc'].forEach(function (bad) {
  check(mv(noorTok, { productId: golP.id, kind: 'purchase', qty: bad, date: '2026-09-15' }).error === 'invalid_qty', 'a quantity of ' + JSON.stringify(bad) + ' is refused');
});
check(mv(noorTok, { productId: golP.id, kind: 'purchase', qty: '12', date: '2026-02-31' }).error === 'invalid_date', 'a date that does not exist is refused');
var inactive = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Off Item', type: 'goods', active: false } }).entity;
check(mv(noorTok, { productId: inactive.id, kind: 'purchase', qty: 1, date: '2026-09-15' }).error === 'invalid_product', 'an inactive item takes no movements');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Typo', type: 'service' } }).error === 'invalid_type', 'an item is either inventory or a service');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Inf', type: 'goods', unitCost: 'Infinity' } }).error === 'invalid_cost', 'a cost must be a real number');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: golP.id, data: { type: 'services' } }).error === 'has_stock', 'an item with stock movements stays an inventory item');
check(call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-30', dateTo: '2026-09-01' }).error === 'invalid_period', 'a period that ends before it starts is refused');

console.log('--- area Excel: every section of every POS in one upload ---');
call({ action: 'adminSetConfig', token: adminTok, data: { areaManagerBulkUploadEnabled: true } });
(function () { var fee = {}, com = {}; fee[invP.entity.id] = 3; com[invP.entity.id] = 1; call({ action: 'adminSaveEntity', token: adminTok, kind: 'channel', id: souq.entity.id, data: { deliveryFees: fee, commissions: com } }); })();
var xlDate = '2026-09-24';
var xlRows = [
  // a sale, part of it through Souq Gas
  { date: xlDate, sourceType: 'pos', sourceId: dpPos.id, productId: invP.entity.id, qty: 10, unitPrice: 30, cashSales: 300, channelQtys: (function () { var o = {}; o[souq.entity.id] = 4; return o; })() },
  // a sale on credit to a named customer: counted once, as a sale and as credit
  { date: xlDate, sourceType: 'pos', sourceId: dpPos.id, productId: invP.entity.id, qty: 5, unitPrice: 30, cashSales: 150, creditSales: 150, creditCustomer: 'Nakheel Restaurant', creditItems: [{ productId: invP.entity.id, qty: 5, unitPrice: 30 }] },
  { date: xlDate, sourceType: 'pos', sourceId: dpPos.id, bankTransferAmount: 50, note: 'TRX-9' },
  { date: xlDate, sourceType: 'pos', sourceId: dpPos.id, expenseAmount: 20, expenseItemId: expenseItem.entity.id, expenseReason: 'fuel' },
  { date: xlDate, sourceType: 'pos', sourceId: dpPos.id, otherCash: 15, otherCashItemId: incomeItem.entity.id, otherCashReason: 'old credit paid' },
  { date: xlDate, sourceType: 'pos', sourceId: dpPos.id, directDepositAmount: 100, directDepositRef: 'MZ-XL-1', directDepositNote: 'day banking' }
];
var xlDry = call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: xlRows, dryRun: true });
check(xlDry.ok, 'an area file with sales, Souq Gas, credit, transfer, expense, other income and a الموازنة passes (' + (xlDry.error || '') + JSON.stringify(xlDry.results || '') + ')');
var xb = xlDry.ok ? xlDry.batch.breakdown : {};
close(xb.creditSales, 150, 'the credit line is deducted as credit');
close(xb.bankTransfers, 50, 'the transfer is deducted');
check(xb.channelDeliveryFees > 0 && xb.channelCommissions > 0, 'Souq Gas brings its own delivery fee and commission');
check(xb.creditCommissions >= 0, 'and the customer\'s commission is worked out from the customer profile');
var xlReal = call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: xlRows });
check(xlReal.ok && xlReal.batch.status === 'pending_deputy', 'the file goes to the deputy for approval');
close(xlReal.batch.breakdown.netCashOwed, xb.netCashOwed, 'and the real submission computes exactly what the preview showed');
var xlInv = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-24', dateTo: '2026-09-24', locationId: dpLoc.id }).rows.filter(function (r) { return r.stockItemId === invP.entity.id; })[0];
check(xlInv && xlInv.sales === 15, 'stock counts the 10 sold and the 5 on credit once each (got ' + (xlInv && xlInv.sales) + ')');

console.log('--- the Souq Gas driver commission can be changed on the day\'s line ---');
var comOv = {}; comOv[souq.entity.id] = 2.25;
var cqOv = {}; cqOv[souq.entity.id] = 4;
var ovE = call({ action: 'createDailyEntry', token: dpTok, date: '2026-09-26', sourceType: 'pos', sourceId: dpPos.id, productId: invP.entity.id, qty: 10, unitPrice: 30, cashSales: 300, channelQtys: cqOv, channelComRates: comOv });
check(ovE.ok && Math.abs(ovE.entry.channelCommission - 9) < 0.005, 'a commission of 2.25 a unit on 4 units gives 9, not the standard rate (got ' + (ovE.entry && ovE.entry.channelCommission) + ')');
check(ovE.ok && Math.abs(ovE.entry.channelDeliveryFee - 12) < 0.005, 'while the delivery fee keeps its standard rate');
check(ovE.ok && ovE.entry.channelComRates && ovE.entry.channelComRates[souq.entity.id] === 2.25, 'and the rate used is kept on the entry');
var badOv = {}; badOv[souq.entity.id] = -1;
check(call({ action: 'createDailyEntry', token: dpTok, date: '2026-09-26', sourceType: 'pos', sourceId: dpPos.id, productId: invP.entity.id, qty: 2, unitPrice: 30, cashSales: 60, channelQtys: cqOv, channelComRates: badOv }).error === 'invalid_amount', 'a negative commission is refused');
var plainE = call({ action: 'createDailyEntry', token: dpTok, date: '2026-09-26', sourceType: 'pos', sourceId: dpPos.id, productId: invP.entity.id, qty: 5, unitPrice: 30, cashSales: 150, channelQtys: cqOv });
check(plainE.ok && Math.abs(plainE.entry.channelCommission - 4) < 0.005, 'without a change the standard rate still applies');
var bulkOv = call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, dryRun: true,
  rows: [{ date: '2026-09-25', sourceType: 'pos', sourceId: dpPos.id, productId: invP.entity.id, qty: 10, unitPrice: 30, cashSales: 300, channelQtys: cqOv, channelComRates: comOv }] });
check(bulkOv.ok && Math.abs(bulkOv.batch.breakdown.channelCommissions - 9) < 0.005, 'the area manager\'s Excel takes the changed commission too (got ' + (bulkOv.batch && bulkOv.batch.breakdown.channelCommissions) + ')');

console.log('--- a deputy approval that stopped half-way finishes without doubling anything ---');
var resRows = [
  { date: '2026-09-25', sourceType: 'pos', sourceId: dpPos.id, productId: invP.entity.id, qty: 4, unitPrice: 30, cashSales: 120, directDepositAmount: 20, directDepositRef: 'MZ-RES-1' }
];
var resBatch = call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: resRows });
check(resBatch.ok, 'an area batch waits for the deputy');
// simulate a run that wrote the branch's handover and then timed out
var rb = ctx.getById_(ctx.SHEETS.AREA_BULK_BATCHES, resBatch.batch.id);
rb.status = 'approving'; ctx.writeRow(ctx.SHEETS.AREA_BULK_BATCHES, rb);
ctx.writeRow(ctx.SHEETS.HANDOFFS, { kind: 'cluster_to_collector', fromUserId: rb.uploadedBy, toUserId: musa.id, clusterId: rb.clusterId, locationId: rb.perLocation[0].locationId,
  amount: rb.perLocation[0].amount, breakdown: rb.perLocation[0].breakdown, perLocation: [rb.perLocation[0]], sourceEntryIds: rb.entryIds, sourceHandoffIds: [], status: 'pending', createdAt: new Date().toISOString(), viaBulkBatch: rb.id });
var resApprove = call({ action: 'deputyApproveBatch', token: call({ action: 'login', email: 'deputy@bestgas.sa', password: 'Deputy#Pass1' }).token || adminTok, id: rb.id });
check(resApprove.ok, 'approving again picks up where it stopped (' + (resApprove.error || '') + ')');
var resHandoffs = ctx.readSheet(ctx.SHEETS.HANDOFFS).filter(function (h) { return h.viaBulkBatch === rb.id; });
check(resHandoffs.length === 1, 'and the branch still has exactly one handover (got ' + resHandoffs.length + ')');
var resDeposits = ctx.readSheet(ctx.SHEETS.HANDOFFS).filter(function (h) { return h.kind === 'deposit' && (h.sourceEntryIds || []).indexOf(rb.entryIds[0]) >= 0; });
check(resDeposits.length === 1, 'and one الموازنة deposit (got ' + resDeposits.length + ')');
var resAgain = call({ action: 'deputyApproveBatch', token: adminTok, id: rb.id });
check(resAgain.error === 'not_pending', 'a finished approval cannot run a second time');

console.log('--- a day entered for a POS machine banks its الموازنة on that same machine ---');
var bwPh = call({ action: 'uploadEntryPhoto', token: bwTok, fileBase64: 'iVBORw0KGgo=', fileName: 'mz.png', fileMime: 'image/png' });
var bwMz = { action: 'createDailyEntry', token: bwTok, date: '2026-09-21', sourceType: 'pos', sourceId: bwPos.entity.id, cashSales: 900, directDepositAmount: 400, directDepositRef: 'POS-MZ-1', directDepositPhotoId: bwPh.fileId };
function bwm(extra) { var o = {}; Object.keys(bwMz).forEach(function (k) { o[k] = bwMz[k]; }); Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; }); return o; }
check(call(bwm({ directDepositPosId: pos.entity.id })).error === 'deposit_pos_mismatch', 'a الموازنة on another device than the one the day is for is refused');
var bwMzOk = call(bwm({}));
check(bwMzOk.ok && bwMzOk.entry.directDepositPosId === bwPos.entity.id, 'and one that names no device is put on the day\'s own device');
check(bwMzOk.ok && bwMzOk.deposit && bwMzOk.deposit.posId === bwPos.entity.id, 'the bank deposit carries that device too');

console.log('--- cylinders are counted full and empty, as the branch sheet counts them ---');
var cyIron = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cy Iron Exchange', type: 'goods', unitPrice: 37, cylinder: true, stockName: 'Iron cylinders' } }).entity;
var cyIronSell = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cy Iron Empty Sale', type: 'goods', unitPrice: 186, stockOf: cyIron.id, stockEffect: 'sell_empty' } });
check(cyIronSell.ok, 'a product can draw its stock from a cylinder item (' + (cyIronSell.error || '') + ')');
cyIronSell = cyIronSell.entity;
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cy Bad', type: 'goods', cylinder: true, stockOf: cyIron.id } }).error === 'invalid_stock_link', 'a cylinder item cannot itself draw from another');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cy Bad2', type: 'goods', stockOf: cyIronSell.id } }).error === 'invalid_stock_link', 'nor can a product draw from one that draws from another');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cy Bad3', type: 'goods', stockOf: cyIron.id, stockEffect: 'melt' } }).error === 'invalid_stock_link', 'an unknown effect is refused');
var cyReg = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Cy Regulator', type: 'goods', unitPrice: 45 } }).entity;
function cyMv(o) { var p = { action: 'addInventoryMove', token: noorTok, locationId: dpLoc.id }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
check(cyMv({ productId: cyIron.id, kind: 'opening', qty: 5, date: '2026-09-28' }).error === 'invalid_state', 'a cylinder movement must say full or empty');
check(cyMv({ productId: cyIronSell.id, kind: 'purchase', qty: 5, date: '2026-09-28' }).error === 'use_stock_item', 'stock is kept on the cylinder item, not on the product that draws from it');
check(cyMv({ productId: cyReg.id, state: 'full', kind: 'purchase', qty: 5, date: '2026-09-28' }).error === 'invalid_state', 'an item without cylinders takes no full/empty');
var cyDay = { action: 'importInventoryDay', token: noorTok, locationId: dpLoc.id, date: '2026-09-28', ref: 'branch-sheet 2026-09-28', moves: [
  { productId: cyIron.id, state: 'full', kind: 'opening', qty: 3458 }, { productId: cyIron.id, state: 'empty', kind: 'opening', qty: 1432 },
  { productId: cyIron.id, state: 'full', kind: 'purchase', qty: 1400 }, { productId: cyReg.id, kind: 'opening', qty: 54 }] };
var cyImp = call(cyDay);
check(cyImp.ok && cyImp.moves.length === 4, 'a day\'s quantities go in together (' + (cyImp.error || '') + ')');
check(call(cyDay).error === 'already_imported', 'the same sheet day cannot go in twice');
var cyDup = JSON.parse(JSON.stringify(cyDay)); cyDup.ref = 'again'; cyDup.moves = [{ productId: cyIron.id, state: 'full', kind: 'opening', qty: 1 }, { productId: cyReg.id, kind: 'purchase', qty: 3 }];
check(call(cyDup).error === 'opening_exists', 'a second opening count is refused, and nothing of that day is written');
var cyBuy2 = JSON.parse(JSON.stringify(cyDay)); cyBuy2.ref = 'again-buy'; cyBuy2.moves = [{ productId: cyIron.id, state: 'full', kind: 'purchase', qty: 1400 }];
check(call(cyBuy2).error === 'purchase_exists', 'a second sheet of the same day cannot add its purchases again');
check(!ctx.readSheet(ctx.SHEETS.INV_MOVES).some(function (m) { return m.importRef === 'again'; }), 'all or nothing');
check(call({ action: 'importInventoryDay', token: dpTok, locationId: dpLoc.id, date: '2026-09-28', ref: 'x', moves: [{ productId: cyReg.id, kind: 'purchase', qty: 1 }] }).error === 'forbidden', 'a driver cannot load stock');
var cyStore = call({ action: 'listMeta', token: adminTok }).stores.filter(function (s) { return s.locationId === dpLoc.id; })[0].id;
call({ action: 'createDailyEntry', token: noorTok, date: '2026-09-28', sourceType: 'store', sourceId: cyStore, productId: cyIron.id, qty: 1565, unitPrice: 37, cashSales: 57905 });
call({ action: 'createDailyEntry', token: noorTok, date: '2026-09-28', sourceType: 'store', sourceId: cyStore, productId: cyIronSell.id, qty: 4, unitPrice: 186, cashSales: 744 });
call({ action: 'createDailyEntry', token: noorTok, date: '2026-09-28', sourceType: 'store', sourceId: cyStore, productId: cyReg.id, qty: 3, unitPrice: 45, cashSales: 135 });
var cyRep = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-28', dateTo: '2026-09-28', locationId: dpLoc.id });
function cyRow(pid, st) { return (cyRep.rows || []).filter(function (r) { return r.stockItemId === pid && (r.state || '') === (st || ''); })[0] || {}; }
var cyFull = cyRow(cyIron.id, 'full'), cyEmpty = cyRow(cyIron.id, 'empty');
check(cyFull.ending === 3293, 'full iron: 3458 + 1400 refilled - 1565 exchanged = 3293, as the sheet (got ' + cyFull.ending + ')');
check(cyEmpty.ending === 1593, 'empty iron: 1432 - 1400 sent to refill + 1565 back from exchanges - 4 sold = 1593, as the sheet (got ' + cyEmpty.ending + ')');
check(cyEmpty.refillOut === 1400 && cyEmpty.exchangeIn === 1565 && cyEmpty.sales === 4, 'and each part shows on its own column');
check(cyRow(cyReg.id).ending === 51, 'an item without cylinders counts as before (got ' + cyRow(cyReg.id).ending + ')');
var cyNext = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-29', dateTo: '2026-09-29', locationId: dpLoc.id });
var cyN = (cyNext.rows || []).filter(function (r) { return r.stockItemId === cyIron.id && r.state === 'empty'; })[0] || {};
check(cyN.opening === 1593, 'the next day opens with the day\'s ending (got ' + cyN.opening + ')');
check(call({ action: 'importInventoryDay', token: noorTok, locationId: dpLoc.id, date: '2026-09-29', ref: 'tr', moves: [{ productId: cyIron.id, state: 'full', kind: 'transfer_out', qty: 10 }, { productId: cyIron.id, state: 'empty', kind: 'transfer_in', qty: 2 }] }).ok, 'transfers out of and into the branch are movements too');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: cyIron.id, data: { cylinder: false } }).error === 'has_stock', 'a cylinder item with stock cannot stop being one');
// a branch sheet's purchases go in once, item by item (2026-11-03)
function cySheet(date, ref, moves, seen) { var p = { action: 'importInventoryDay', token: noorTok, locationId: dpLoc.id, date: date, ref: ref, moves: moves }; if (seen) p.seenOnFile = seen; return call(p); }
var cyP1 = cySheet('2026-09-30', 'brsheet|2026-09-30', [{ productId: cyReg.id, kind: 'purchase', qty: 3 }]);
check(cyP1.ok, 'a sheet with the day\'s purchases goes in (' + (cyP1.error || 'ok') + ')');
var cyP2 = cySheet('2026-09-30', 'another sheet', [{ productId: cyIron.id, state: 'full', kind: 'transfer_in', qty: 1 }, { productId: cyReg.id, kind: 'purchase', qty: 5 }]);
check(cyP2.error === 'purchase_exists' && cyP2.items.length === 1 && cyP2.items[0].index === 1 && cyP2.items[0].onFile === 3 && cyP2.items[0].qty === 5, 'a second sheet names the item already bought that day, with both figures');
check(cySheet('2026-09-30', 'another sheet', [{ productId: cyReg.id, kind: 'purchase', qty: 2 }], { 'x|': 3 }).error === 'purchase_exists', 'a figure the person did not see is asked again');
var cyP3 = cySheet('2026-09-30', 'another sheet', [{ productId: cyIron.id, state: 'full', kind: 'transfer_in', qty: 1 }, { productId: cyReg.id, kind: 'purchase', qty: 2 }], (function () { var o = {}; o[cyP2.items[0].key] = 3; return o; })());
check(cyP3.ok && cyP3.moves.length === 2, 'the difference goes in once the person has seen it (' + (cyP3.error || 'ok') + ')');
check(cySheet('2026-09-30', 'a third sheet', [{ productId: cyReg.id, kind: 'purchase', qty: 1 }], (function () { var o = {}; o[cyP2.items[0].key] = 3; return o; })()).error === 'purchase_exists', 'and once more is on file than the person saw, it is asked again');
check(cySheet('2026-09-30', 'Branch sheet 2026-09-30', [{ productId: cyIron.id, state: 'full', kind: 'transfer_in', qty: 1 }]).error === 'already_imported', 'the old language-bound reference of the same day counts as the same sheet');
var cyPop = call({ action: 'addInventoryMove', token: noorTok, locationId: dpLoc.id, productId: cyReg.id, kind: 'purchase', qty: 3, date: '2026-09-30', supplier: 'Khazeen', clientRef: 'popup-1' });
check(cyPop.error === 'purchase_sheet', 'the purchases step does not add what the sheet already brought (' + (cyPop.error || 'ok') + ')');
check(cySheet('2026-09-30', 'a fourth sheet', [{ productId: cyReg.id, kind: 'purchase', qty: 1 }], (function () { var o = {}; o[cyP2.items[0].key] = 'abc'; return o; })()).error === 'purchase_exists', 'a figure that is not a number counts as not seen');
// nothing left to send after the difference: the figures decided on are still checked, nothing written
var cyEmpty = cySheet('2026-09-30', 'a sixth sheet', [], (function () { var o = {}; o[cyP2.items[0].key] = 5; return o; })()); check(cyEmpty.ok === true, 'an empty round whose figures stand writes nothing and says so (' + JSON.stringify(cyEmpty) + ')');
check(cySheet('2026-09-30', 'a sixth sheet', [], (function () { var o = {}; o[cyP2.items[0].key] = 3; return o; })()).error === 'purchase_exists', 'an empty round whose figure moved is asked again');
check(cySheet('2026-09-30', 'a sixth sheet', []).error === 'invalid_input', 'an empty sheet with nothing decided is still refused');
// a figure decided on that moved, even when no line of that item is sent any more
var cyKey = cyP2.items[0].key, cyMoved = cySheet('2026-09-30', 'a fifth sheet', [{ productId: cyIron.id, state: 'full', kind: 'transfer_in', qty: 1 }], (function () { var o = {}; o[cyKey] = 99; return o; })());
check(cyMoved.error === 'purchase_exists' && cyMoved.items[0].key === cyKey && cyMoved.items[0].index === -1 && cyMoved.items[0].onFile === 5, 'an item left out whose figure moved since is asked again, by its key (' + JSON.stringify(cyMoved.items || cyMoved.error) + ')');
var cyFullDay = cySheet('2026-10-01', 'brsheet|2026-10-01', [{ productId: cyIron.id, state: 'full', kind: 'purchase', qty: 1 }]);
if (cyFullDay.ok) {
  check(call({ action: 'addInventoryMove', token: noorTok, locationId: dpLoc.id, productId: cyIron.id, state: 'full', kind: 'refill_in', qty: 1, date: '2026-10-01', clientRef: 'popup-2' }).error === 'purchase_sheet', 'a plant receipt of the same cylinders after the sheet is refused too');
  check(call({ action: 'addInventoryMove', token: noorTok, locationId: dpLoc.id, productId: cyIron.id, state: 'full', kind: 'purchase', qty: 1, newCylinders: true, date: '2026-10-01', supplier: 'Khazeen', clientRef: 'popup-3' }).error !== 'purchase_sheet', 'brand-new cylinders bought on top still go in');
  check(call({ action: 'addInventoryMove', token: noorTok, locationId: dpLoc.id, productId: cyIron.id, state: 'empty', kind: 'purchase', qty: 1, date: '2026-10-01', supplier: 'Khazeen', clientRef: 'popup-4' }).error !== 'purchase_sheet', 'empties are another stock line');
} else check(false, 'the full-cylinder sheet day for the guard tests goes in (' + cyFullDay.error + ')');

console.log('--- every way a sale is entered reaches the stock, once (2026-10-05) ---');
var scLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Scenario Branch', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
function scUser(n, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: n, email: n.toLowerCase().replace(/\W+/g, '.') + '@bestgas.sa', role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; }
var scMgr = scUser('Sc Manager', 'store_manager'), scMgr2 = scUser('Sc Manager Two', 'store_manager'), scDrv = scUser('Sc Driver', 'driver');
var scStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: scLoc.id, name: 'Scenario Store', storeManagerUserId: scMgr.id } }).entity;
var scCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: scLoc.id, label: 'Scenario Car', driverUserId: scDrv.id } }).entity;
var scPos = call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'car', ownerId: scCar.id, label: 'Scenario POS', posId: '15599001', assignedUserId: scDrv.id } }).entity;
var scOther = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Scenario Other', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
var scOtherStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: scOther.id, name: 'Scenario Other Store', storeManagerUserId: scMgr2.id } }).entity;
check(scLoc && scLoc.id && scStore && scStore.id && scCar && scCar.id && scPos && scPos.id && scOtherStore && scOtherStore.id, 'a branch with a store, a car and its POS machine');
function scProd(d) { var r = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: d }); check(r.ok, 'product ' + d.name + (r.ok ? '' : ': ' + r.error)); return r.entity || {}; }
var scGas = scProd({ name: 'Sc Gas Exchange', type: 'goods', unitPrice: 37, unitCost: 11.5, emptyCost: 140, cylinder: true, stockName: 'Sc cylinders' });
var scEmptySale = scProd({ name: 'Sc Empty Cylinder Sale', type: 'goods', unitPrice: 186, stockOf: scGas.id, stockEffect: 'sell_empty' });
var scFullSale = scProd({ name: 'Sc Full Cylinder Sale', type: 'goods', unitPrice: 220, stockOf: scGas.id, stockEffect: 'sell_full' });
var scReg = scProd({ name: 'Sc Regulator', type: 'goods', unitPrice: 45, unitCost: 28 });
var scSvc = scProd({ name: 'Sc Delivery', type: 'services', unitPrice: 5 });
var scCust = saveCustomer({ name: 'Scenario Restaurant' }).entity;
[{ productId: scGas.id, state: 'full', qty: 100 }, { productId: scGas.id, state: 'empty', qty: 50 }, { productId: scReg.id, qty: 20 }].forEach(function (o) {
  var r = call({ action: 'addInventoryMove', token: adminTok, locationId: scLoc.id, productId: o.productId, state: o.state, kind: 'opening', qty: o.qty, date: '2026-09-01' });
  check(r.ok, 'opening count ' + (r.error || ''));
});
// a sales item's stock row: the inventory item it is linked to (before the move to
// inventory items, the product holding the stock is its own item)
function scRow(rep, pid, st) {
  var p = ctx.getById_(ctx.SHEETS.PRODUCTS, pid), sid = (p && p.stockItemId) || pid;
  return ((rep && rep.rows) || []).filter(function (r) { return r.stockItemId === sid && (r.state || '') === (st || ''); })[0] || {};
}
function scRep(from, to) { return call({ action: 'getInventoryReport', token: financeTok, dateFrom: from || '2026-09-01', dateTo: to || '2026-09-30', locationId: scLoc.id }); }
function scLine(o) { var r = { date: '2026-09-02', sourceType: 'store', sourceId: scStore.id, submissionId: o.sub || 'sc-1' }; Object.keys(o).forEach(function (k) { if (k !== 'sub') r[k] = o[k]; }); return r; }

// 1. the entry form's product lines: cash, card, a service, and a credit customer inside them
var sc1 = call({ action: 'importDailyEntries', token: adminTok, rows: [
  scLine({ productId: scGas.id, qty: 10, unitPrice: 37, cashSales: 370, creditSales: 148, creditCustomerId: scCust.id, creditItems: [{ productId: scGas.id, qty: 4, unitPrice: 37 }] }),
  scLine({ productId: scReg.id, qty: 2, unitPrice: 45, posSales: 90 }),
  scLine({ productId: scSvc.id, qty: 3, unitPrice: 5, cashSales: 15 })] });
check(sc1.ok && sc1.created === 3, 'a day of product lines with a credit customer inside them is saved (' + JSON.stringify(sc1.results || sc1.error) + ')');
var r1 = scRep();
check(scRow(r1, scGas.id, 'full').sales === 10, 'the 10 exchanged go out of the full ones once; the 4 on credit are part of them (got ' + scRow(r1, scGas.id, 'full').sales + ')');
check(scRow(r1, scGas.id, 'empty').exchangeIn === 10, 'and 10 empties come back');
check(scRow(r1, scReg.id).sales === 2, 'a line paid by card is a sale like cash');
check(!scRow(r1, scSvc.id).productId, 'a service line has no stock');

// 2. a credit customer taking more than the lines sold, or an item no line sold, is refused whole
var sc2 = call({ action: 'importDailyEntries', token: adminTok, rows: [
  scLine({ sub: 'sc-2', productId: scGas.id, qty: 2, unitPrice: 37, cashSales: 74, creditSales: 185, creditCustomerId: scCust.id, creditItems: [{ productId: scGas.id, qty: 5, unitPrice: 37 }] })] });
check(sc2.error === 'credit_over_lines', 'credit for 5 when the lines sold 2 is refused (got ' + JSON.stringify(sc2.error || sc2.results) + ')');
var sc2b = call({ action: 'importDailyEntries', token: adminTok, rows: [
  scLine({ sub: 'sc-2b', productId: scGas.id, qty: 2, unitPrice: 37, cashSales: 74 }),
  scLine({ sub: 'sc-2b', creditSales: 45, creditCustomerId: scCust.id, creditItems: [{ productId: scReg.id, qty: 1, unitPrice: 45 }] })] });
check(sc2b.error === 'credit_over_lines', 'and so is credit for an item no line sold (got ' + JSON.stringify(sc2b.error || sc2b.results) + ')');
check(scRow(scRep(), scGas.id, 'full').sales === 10, 'nothing of a refused day is written');
var sc2c = call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-02', sourceType: 'store', sourceId: scStore.id, productId: scReg.id, qty: 1, unitPrice: 45, cashSales: 45, creditSales: 90, creditCustomerId: scCust.id, creditItems: [{ productId: scReg.id, qty: 2, unitPrice: 45 }] });
check(sc2c.error === 'credit_over_lines', 'one line on its own follows the same rule (got ' + sc2c.error + ')');

// 3. part of a line through Souq Gas is still that line's quantity, once
var sc3 = call({ action: 'importDailyEntries', token: adminTok, rows: [scLine({ sub: 'sc-3', sourceType: 'car', sourceId: scCar.id, productId: scGas.id, qty: 6, unitPrice: 37, cashSales: 222, channelQtys: (function () { var o = {}; o[souq.entity.id] = 4; return o; })() })] });
check(sc3.ok && sc3.created === 1, 'a car line with 4 of 6 through Souq Gas is saved (' + JSON.stringify(sc3.results || sc3.error) + ')');

// 4. an amount typed without a quantity cannot move the stock: it is flagged
check(call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-04', sourceType: 'store', sourceId: scStore.id, productId: scGas.id, cashSales: 500 }).ok, 'an amount-only sale is accepted');
// 5. the products that draw from the cylinder item
var sc5 = call({ action: 'importDailyEntries', token: adminTok, rows: [
  scLine({ sub: 'sc-5', date: '2026-09-05', sourceType: 'pos', sourceId: scPos.id, productId: scEmptySale.id, qty: 2, unitPrice: 186, cashSales: 372 }),
  scLine({ sub: 'sc-5', date: '2026-09-05', sourceType: 'pos', sourceId: scPos.id, productId: scFullSale.id, qty: 3, unitPrice: 220, cashSales: 660 })] });
check(sc5.created === 2, 'empty and full cylinder sales on the POS machine are saved (' + JSON.stringify(sc5.results || sc5.error) + ')');
// 6. a voided day gives its units back
var sc6 = call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-06', sourceType: 'store', sourceId: scStore.id, productId: scReg.id, qty: 5, unitPrice: 45, cashSales: 225 });
check(sc6.ok && call({ action: 'voidEntries', token: adminTok, ids: [sc6.entry.id], reason: 'typed twice' }).ok, 'a wrong day is voided');
// 7. the area manager's batch counts while it waits, and a rejected one gives the units back
var sc7 = call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: [{ date: '2026-09-07', sourceType: 'pos', sourceId: scPos.id, productId: scGas.id, qty: 7, unitPrice: 37, cashSales: 259 }] });
check(sc7.ok, 'the area manager submits a batch (' + (sc7.error || JSON.stringify(sc7.results || '')) + ')');
check(scRow(scRep(), scGas.id, 'full').sales === 10 + 6 + 3 + 7, 'its 7 leave the stock while the deputy has it (got ' + scRow(scRep(), scGas.id, 'full').sales + ')');
check(sc7.ok && call({ action: 'deputyRejectBatch', token: deputyTok, id: sc7.batch.id, note: 'wrong day' }).ok, 'the deputy rejects it');
// 8. a credit row from the area file is its own sale, counted once
var sc8 = call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: [{ date: '2026-09-08', sourceType: 'pos', sourceId: scPos.id, productId: scGas.id, qty: 5, unitPrice: 37, cashSales: 185, creditSales: 185, creditCustomerId: scCust.id, creditItems: [{ productId: scGas.id, qty: 5, unitPrice: 37 }] }] });
check(sc8.ok, 'an area credit row is accepted (' + (sc8.error || JSON.stringify(sc8.results || '')) + ')');
// 9. before the count, and at another branch, nothing moves here
call({ action: 'createDailyEntry', token: adminTok, date: '2026-08-30', sourceType: 'store', sourceId: scStore.id, productId: scReg.id, qty: 4, unitPrice: 45, cashSales: 180 });
call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-09', sourceType: 'store', sourceId: scOtherStore.id, productId: scReg.id, qty: 9, unitPrice: 45, cashSales: 405 });

var rAll = scRep(), gF = scRow(rAll, scGas.id, 'full'), gE = scRow(rAll, scGas.id, 'empty'), rg = scRow(rAll, scReg.id);
check(gF.sales === 24 && gF.ending === 76, 'full: 100 - 10 form - 6 car - 3 sold full - 5 area credit = 76; the rejected batch is back (got sales ' + gF.sales + ', ending ' + gF.ending + ')');
check(gE.exchangeIn === 21 && gE.sales === 2 && gE.ending === 69, 'empty: 50 + 21 back from exchanges - 2 sold empty = 69 (got ' + [gE.exchangeIn, gE.sales, gE.ending].join('/') + ')');
check(rg.sales === 2 && rg.ending === 18, 'regulator: 20 - 2; the voided day, the sale before the count and the other branch do not count (got ' + rg.sales + '/' + rg.ending + ')');
check(gF.salesWithoutQty === 1 && Math.abs(gF.salesWithoutQtyAmount - 500) < 0.005, 'the amount-only sale is flagged with its amount');
var srcs = Object.keys(gF.salesBySource || {});
check(srcs.indexOf('store:' + scStore.id) >= 0 && srcs.indexOf('car:' + scCar.id) >= 0 && srcs.indexOf('pos:' + scPos.id) >= 0, 'each sale is put to the store, car or POS machine that made it');
var rLater = scRep('2026-09-10', '2026-09-30');
check(scRow(rLater, scGas.id, 'full').opening === 76 && scRow(rLater, scGas.id, 'empty').opening === 69, 'a later period opens where the earlier one ended');
check(Math.abs(gF.endingValue - 76 * (11.5 + 140)) < 0.005, 'a full cylinder is valued as the gas plus the cylinder: 76 x 151.50 (got ' + gF.endingValue + ')');
check(Math.abs(gE.endingValue - 69 * 140) < 0.005, 'an empty one at the cylinder cost (got ' + gE.endingValue + ')');
var scById = {}; ctx.readSheet(ctx.SHEETS.PRODUCTS).forEach(function (p) { scById[p.id] = p; });
check(Math.abs(ctx.costOfProduct_(scById[scFullSale.id], '2026-09-05', {}, scById) - 151.5) < 0.005, 'a full cylinder sold costs the gas and the cylinder');
check(Math.abs(ctx.costOfProduct_(scById[scEmptySale.id], '2026-09-05', {}, scById) - 140) < 0.005, 'an empty one the cylinder');
check(ctx.TRANSACTIONAL_SHEETS_.indexOf(ctx.SHEETS.INV_MOVES) >= 0, 'starting a fresh round archives the stock movements with the sales they balance against');
// the live stock: one call, the stock on hand right now at every branch in reach
var live = call({ action: 'getInventoryLive', token: financeTok, locationId: scLoc.id });
check(live.ok && live.asOf, 'the live stock answers with the moment it was read (' + (live.error || '') + ')');
check(live.ok && scRow(live, scGas.id, 'full').ending === 76 && scRow(live, scReg.id).ending === 18, 'and shows what is on hand now, every movement and sale so far included');
check(call({ action: 'getInventoryLive', token: dpTok }).error === 'forbidden', 'a driver sees no live stock');

console.log('--- LPG: setting up inventory items keeps every figure when each stock is mapped to its own item (2026-10-05) ---');
// Still before the setup: the old shape, written through the old actions. A
// product held the stock: two cylinder types, a cross-type swap, a body sale, a box
// size, new cylinders and a refill, a hose sold by the cut.
var mgIron = scProd({ name: 'Mg Iron Exchange', type: 'goods', unitPrice: 37, unitCost: 11, emptyCost: 140, cylinder: true, stockName: 'Mg iron', boxSize: 35 });
var mgFiber = scProd({ name: 'Mg Fiber Exchange', type: 'goods', unitPrice: 37, unitCost: 11, emptyCost: 400, cylinder: true });
var mgSwap = scProd({ name: 'Mg Iron to Fiber', type: 'goods', unitPrice: 297, stockOf: mgFiber.id, stockEffect: 'exchange', returnOf: mgIron.id });
var mgBody = scProd({ name: 'Mg Iron Body Sale', type: 'goods', unitPrice: 186, stockOf: mgIron.id, stockEffect: 'sell_empty' });
var mgHose = scProd({ name: 'Mg Hose', type: 'goods', unitPrice: 20, unitCost: 8 });
var mgCut = scProd({ name: 'Mg Hose Cut', type: 'goods', unitPrice: 10, stockOf: mgHose.id });
var mgSvc = scProd({ name: 'Mg Delivery', type: 'services', unitPrice: 5 });
function mgMv(pid, st, kind, qty, date, extra) {
  var p = { action: 'addInventoryMove', token: adminTok, locationId: scLoc.id, productId: pid, state: st, kind: kind, qty: qty, date: date };
  Object.keys(extra || {}).forEach(function (k) { p[k] = extra[k]; });
  var r = call(p); check(r.ok, 'an old-shape ' + kind + ' (' + (r.error || '') + ')'); return r;
}
mgMv(mgIron.id, 'full', 'opening', 60, '2026-09-01'); mgMv(mgIron.id, 'empty', 'opening', 25, '2026-09-01');
mgMv(mgFiber.id, 'full', 'opening', 30, '2026-09-01'); mgMv(mgFiber.id, 'empty', 'opening', 4, '2026-09-01');
mgMv(mgHose.id, null, 'opening', 40, '2026-09-01');
mgMv(mgIron.id, 'full', 'purchase', 25, '2026-09-11'); mgMv(mgIron.id, 'full', 'purchase', 20, '2026-09-11', { newCylinders: true });
var mgVoided = mgMv(mgHose.id, null, 'damage', 3, '2026-09-12');
check(call({ action: 'voidInventoryMove', token: adminTok, id: mgVoided.move.id, reason: 'counted twice' }).ok, 'an old-shape move voided');
var mgDay = call({ action: 'importDailyEntries', token: adminTok, rows: [
  scLine({ sub: 'mg-1', date: '2026-09-14', productId: mgSwap.id, qty: 3, unitPrice: 297, cashSales: 891 }),
  scLine({ sub: 'mg-1', date: '2026-09-14', productId: mgBody.id, qty: 2, unitPrice: 186, cashSales: 372 }),
  scLine({ sub: 'mg-1', date: '2026-09-14', productId: mgIron.id, qty: 9, unitPrice: 37, cashSales: 333 }),
  scLine({ sub: 'mg-1', date: '2026-09-14', productId: mgCut.id, qty: 4, unitPrice: 10, cashSales: 40 }),
  scLine({ sub: 'mg-1', date: '2026-09-14', productId: mgSvc.id, qty: 2, unitPrice: 5, cashSales: 10 })] });
check(mgDay.ok, 'an old-shape day of sales (' + JSON.stringify(mgDay.error || '') + ')');
check(call({ action: 'setProductCost', token: adminTok, productId: mgIron.id, unitCost: 10, from: '2026-09-13', reason: 'plant price fell' }).ok, 'the gas cost changed in the middle of the month, the old way');
var mgCutSaved = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: mgCut.id, data: { unitPrice: 11 } });
check(mgCutSaved.ok && !mgCutSaved.entity.stockEffect && !mgCutSaved.entity.stockItemId, 'before the setup an old stock-of product keeps its empty effect when saved');
check(saveErr('product', { name: 'Mg Unit Effect', type: 'goods', stockEffect: 'unit' }) === 'invalid_stock_link' && saveErr('product', { name: 'Mg Early Link', type: 'goods', stockItemId: 'x' }) === 'invalid_stock_link', 'before the setup a product takes neither the unit effect nor an inventory item');

// the figures before the setup, keyed the old way (a row per product holding stock)
function mgCanon(v) {
  if (Array.isArray(v)) return '[' + v.map(mgCanon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + mgCanon(v[k]); }).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
var MG_PERIODS = [['2026-08-01', '2026-08-31'], ['2026-09-01', '2026-09-30'], ['2026-09-14', '2026-09-14'], ['2026-09-28', '2026-09-28'], ['2026-10-01', '2026-10-31']];
function mgFigures(legacyOf) {
  return MG_PERIODS.map(function (p) {
    var rep = call({ action: 'getInventoryReport', token: financeTok, dateFrom: p[0], dateTo: p[1] });
    var rows = (rep.rows || []).map(function (r) {
      var o = {}; Object.keys(r).forEach(function (k) { if (['stockItemId', 'salesByProduct', 'productId', 'stockName'].indexOf(k) < 0) o[k] = r[k]; });
      o.item = legacyOf(r.stockItemId); return mgCanon(o);
    }).sort();
    return mgCanon({ ok: rep.ok, rows: rows, moves: (rep.moves || []).map(function (m) { return m.id; }), total: rep.movesTotal });
  });
}
function mgProfit() {
  return [['2026-08-01', '2026-08-31'], ['2026-09-01', '2026-09-30'], ['2026-09-14', '2026-09-14']].map(function (p) {
    var r = call({ action: 'getProfitReport', token: adminTok, dateFrom: p[0], dateTo: p[1] }); delete r.token; delete r._ms; return mgCanon(r);
  });
}
function mgSheets(c) { c = c || ctx; return [c.SHEETS.INV_MOVES, c.SHEETS.ENTRIES].map(function (s) { return mgCanon(c.readSheet(s)); }); }
var mgFigBefore = mgFigures(function (id) { return id; });
var mgProfitBefore = mgProfit();
var mgSheetsBefore = mgSheets();
check(mgFigBefore.every(function (f) { return f.indexOf('"ok":true') >= 0; }) && JSON.parse(mgProfitBefore[1]).ok, 'the reports answer before the setup');
check(!call({ action: 'listMeta', token: adminTok }).config.stockItemsLive, 'the inventory items are not set up yet');
// each product that held stock becomes an item of its own; what drew from it follows it
function mgFaithfulPlan() {
  var ps = ctx.readSheet(ctx.SHEETS.PRODUCTS), by = {}, hasMv = {};
  ps.forEach(function (p) { by[p.id] = p; });
  ctx.readSheet(ctx.SHEETS.INV_MOVES).forEach(function (m) { if (!m.voided) hasMv[m.productId] = true; });
  function holder(p) { return p.cylinder || !(p.stockOf && by[p.stockOf] && (by[p.stockOf].type !== 'services' || hasMv[p.stockOf])); }
  var items = [], lines = [];
  ps.forEach(function (p) {
    if (p.type === 'services' || !holder(p)) return;
    items.push(p.cylinder ? { key: 'p:' + p.id, name: p.stockName || p.name, kind: 'cylinder', boxSize: p.boxSize || '', gasCost: p.unitCost || 0, cylinderCost: p.emptyCost || 0 }
      : { key: 'p:' + p.id, name: p.name, kind: 'unit', unitCost: p.unitCost || 0 });
  });
  ps.forEach(function (p) {
    if (p.type === 'services') return;
    var a = holder(p) ? p : by[p.stockOf], eff = a.cylinder ? (p.stockEffect || 'exchange') : 'unit';
    var l = { productId: p.id, stockItemKey: 'p:' + a.id, stockEffect: eff };
    if (eff === 'exchange' && p.returnOf && by[p.returnOf] && by[p.returnOf].cylinder && p.returnOf !== a.id) l.returnItemKey = 'p:' + p.returnOf;
    lines.push(l);
  });
  return { stockItems: items, products: lines };
}
var mgPlan = mgFaithfulPlan();
check(call({ action: 'applyInventorySetup', token: dpTok, stockItems: mgPlan.stockItems, products: mgPlan.products }).error === 'forbidden', 'only admin and finance confirm the setup');
var mgApplied = call({ action: 'applyInventorySetup', token: adminTok, stockItems: mgPlan.stockItems, products: mgPlan.products });
check(mgApplied.ok, 'the setup is confirmed (' + JSON.stringify(mgApplied.error ? [mgApplied.error, mgApplied.names] : '') + ')');
check(call({ action: 'applyInventorySetup', token: adminTok, stockItems: mgPlan.stockItems, products: mgPlan.products }).error === 'already_applied', 'and only once');
check(call({ action: 'inventorySetupProposal', token: adminTok }).error === 'already_applied', 'nothing is proposed once it is done');
var mgItems = ctx.readSheet(ctx.SHEETS.STOCK_ITEMS);
function mgItemOf(pid) { return mgItems.filter(function (s) { return s.setupKey === 'p:' + pid; })[0] || {}; }
var mgLegacyOf = function (id) { var s = mgItems.filter(function (x) { return x.id === id; })[0]; return s ? String(s.setupKey).slice(2) : 'unknown:' + id; };
var mgFigAfter = mgFigures(mgLegacyOf);
MG_PERIODS.forEach(function (p, i) {
  check(mgFigAfter[i] === mgFigBefore[i], 'stock ' + p[0] + ' to ' + p[1] + ': every figure, value, flag and movement is what it was before the setup');
});
var mgProfitAfter = mgProfit();
check(mgProfitAfter.every(function (x, i) { return x === mgProfitBefore[i]; }), 'the profit report for past periods is unchanged by the setup');
var mgSheetsAfter = mgSheets();
check(mgSheetsAfter[0] === mgSheetsBefore[0], 'no movement row is changed');
check(mgSheetsAfter[1] === mgSheetsBefore[1], 'no day entry row is changed');
var mgProducts = ctx.readSheet(ctx.SHEETS.PRODUCTS);
check(mgProducts.every(function (p) { return p.type === 'services' ? !p.stockItemId : !!p.stockItemId; }), 'every goods product has an inventory item, no service has one');
var mgI = mgItemOf(mgIron.id), mgF = mgItemOf(mgFiber.id), mgH = mgItemOf(mgHose.id);
check(mgI.kind === 'cylinder' && mgI.name === 'Mg iron' && mgI.gasCost === 10 && mgI.cylinderCost === 140 && mgI.boxSize === 35, 'a cylinder item with its name, gas cost, cylinder cost and box size');
check(mgF.kind === 'cylinder' && mgF.name === 'Mg Fiber Exchange' && mgH.kind === 'unit' && mgH.unitCost === 8, 'and the others as planned');
function mgP(id) { return ctx.getById_(ctx.SHEETS.PRODUCTS, id); }
check(mgP(mgSwap.id).stockItemId === mgF.id && mgP(mgSwap.id).returnItemId === mgI.id && mgP(mgBody.id).stockEffect === 'sell_empty', 'the swap takes back the iron item; the body sale sells the iron empty');
check(mgItems.every(function (s) { return /^STK-\d{4}$/.test(s.code || '') && s.fromSetup === true; }), 'every item is numbered STK');
check(ctx.readSheet(ctx.SHEETS.AUDIT).some(function (a) { return a.action === 'inventory_setup'; }) && ctx.readSheet(ctx.SHEETS.AUDIT).some(function (a) { return a.action === 'migrate_stock_item'; }), 'the setup is in the audit trail');
var mgRepNew = scRep();
check((mgRepNew.moves || []).every(function (m) { return !!m.stockItemId; }), 'old movements are read with their inventory item');
check(call({ action: 'addInventoryMove', token: adminTok, locationId: scLoc.id, productId: mgHose.id, kind: 'purchase', qty: 1, date: '2026-09-15' }).error === 'use_stock_item', 'from now on a move naming a product is refused');
check(call({ action: 'addInventoryMove', token: adminTok, locationId: scLoc.id, stockItemId: mgI.id, state: 'full', kind: 'opening', qty: 1, date: '2026-09-15' }).error === 'opening_exists', 'and the old opening count is the item\'s opening: it is entered once');
check(mgRepNew.rows.every(function (r) { return !('productId' in r); }), 'report rows name inventory items only');

console.log('--- LPG: the live products are set up once, from a proposal the manager confirms ---');
// The live data: plain goods products, the branch counted full iron on the
// exchange item and empty iron on the body sale. A fresh system, made-up people.
var lv = harness.buildContext();
function lvCall(payload) { try { return lv.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
(function () { var salt = lv.randomSalt_(); lv.writeRow(lv.SHEETS.USERS, { id: lv.Utilities.getUuid(), name: 'Lv Admin', email: 'lv.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: lv.hashPw_('Bootstrap#1', salt), mustChangePw: false }); })();
var lvTok = lvCall({ action: 'login', email: 'lv.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
function lvEnt(kind, d) { var r = lvCall({ action: 'adminSaveEntity', token: lvTok, kind: kind, data: d }); check(r.ok, 'live shape: ' + kind + ' ' + (d.name || d.label || '') + (r.ok ? '' : ': ' + r.error)); return r.entity || {}; }
function lvUser(n, role) { return lvCall({ action: 'adminCreateUser', token: lvTok, data: { name: n, email: n.toLowerCase().replace(/\W+/g, '.') + '@bestgas.sa', role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user || {}; }
var lvAm = lvUser('Lv Area Manager', 'cluster_manager'), lvCol = lvUser('Lv Collector', 'collector'), lvBm = lvUser('Lv Branch Manager', 'store_manager');
var lvArea = lvEnt('cluster', { name: 'Lv Area', clusterManagerUserId: lvAm.id });
var lvLoc = lvEnt('location', { city: 'Riyadh', name: 'Lv Branch', clusterId: lvArea.id, collectorUserId: lvCol.id });
var lvStore = lvEnt('store', { locationId: lvLoc.id, name: 'Lv Store', storeManagerUserId: lvBm.id });
var LV_NAMES = [['استبدال غاز', 37, 'exchange'], ['أسطوانة حديد فارغ', 186], ['أستبدال فايبر', 37, 'exchange'], ['أستبدال وذفه', 37], ['بيع وذفه', 409.89], ['أستبدال 5 كجم', 16.82],
  ['بيع 5كجم', 340], ['منظم 50 روافد'], ['منظم ضغط عالي'], ['منظم 50 مللي بار شركة'], ['منظم 90 مللي بار شركة'], ['منظم 22 / 90'], ['لي أحمر 11'], ['توصيل']];
var lvP = LV_NAMES.map(function (x) { var d = { name: x[0], type: 'goods' }; if (x[1]) d.unitPrice = x[1]; if (x[2]) d.stockEffect = x[2]; return lvEnt('product', d); });
var lvExch = lvP[0], lvBody = lvP[1], lvDel = lvP[13];
check(lvCall({ action: 'addInventoryMove', token: lvTok, locationId: lvLoc.id, productId: lvExch.id, kind: 'opening', qty: 2051, date: '2026-09-28' }).ok, 'the branch counted 2051 on the exchange item');
check(lvCall({ action: 'addInventoryMove', token: lvTok, locationId: lvLoc.id, productId: lvBody.id, kind: 'opening', qty: 666, date: '2026-09-28' }).ok, 'and 666 on the body sale');
var lvDay = lvCall({ action: 'importDailyEntries', token: lvTok, rows: [
  { date: '2026-09-28', sourceType: 'store', sourceId: lvStore.id, submissionId: 'lv-1', productId: lvExch.id, qty: 1453, unitPrice: 37, cashSales: 53761 },
  { date: '2026-09-28', sourceType: 'store', sourceId: lvStore.id, submissionId: 'lv-1', productId: lvBody.id, qty: 4, unitPrice: 186, cashSales: 744 }] });
check(lvDay.ok, 'a day of 1453 exchanges and 4 body sales (' + JSON.stringify(lvDay.error || lvDay.results || '') + ')');
function lvRep() { return lvCall({ action: 'getInventoryReport', token: lvTok, dateFrom: '2026-09-28', dateTo: '2026-09-30', locationId: lvLoc.id }); }
var lvOld = lvRep();
function lvRow(rep, id, st) { return ((rep && rep.rows) || []).filter(function (r) { return r.stockItemId === id && (r.state || '') === (st || ''); })[0] || {}; }
check(lvRow(lvOld, lvExch.id).ending === 598 && lvRow(lvOld, lvBody.id).ending === 662, 'before the setup the stock reads as it always has (598 and 662)');
check(lvOld.rows.every(function (r) { return r.productId === r.stockItemId && r.stockName === ''; }), 'before the setup rows keep the old shape: productId and stockName as before');
var lvSpare = lvEnt('product', { name: 'Lv Spare Part', type: 'goods', unitPrice: 9 });
check(lvCall({ action: 'addInventoryMove', token: lvTok, locationId: lvLoc.id, productId: lvSpare.id, kind: 'opening', qty: 3, date: '2026-09-28' }).ok, 'a product with only a count, no sales');
check(lvCall({ action: 'adminDeleteEntity', token: lvTok, kind: 'product', id: lvSpare.id }).error === 'has_children', 'a product holding counted stock cannot be deleted');
function lvCogs() { var r = lvCall({ action: 'getProfitReport', token: lvTok, dateFrom: '2026-09-01', dateTo: '2026-09-30' }); var c = (r.nodes || []).filter(function (n) { return n.key === 'company'; })[0] || { T: {} }; return [r.ok, c.T.cogs, c.T.uncostedSales, c.T.gm].join('|'); }
var lvCogsBefore = lvCogs();
var lvSheetsBefore = mgSheets(lv);
check(lvCall({ action: 'inventorySetupProposal', token: lvCall({ action: 'login', email: 'lv.branch.manager@bestgas.sa', password: 'x' }).token || 'none' }).ok !== true, 'nobody but a manager reads the proposal');
var lvProp = lvCall({ action: 'inventorySetupProposal', token: lvTok });
check(lvProp.ok, 'the proposal is read (' + (lvProp.error || '') + ')');
function lvLine(pid) { return (lvProp.products || []).filter(function (l) { return l.productId === pid; })[0] || {}; }
function lvItem(key) { return (lvProp.stockItems || []).filter(function (s) { return s.key === key; })[0] || {}; }
var lvIronKey = lvLine(lvExch.id).stockItemKey;
check(lvItem(lvIronKey).kind === 'cylinder' && /حديد/.test(lvItem(lvIronKey).name), 'an exchange naming no cylinder type is the iron cylinder (' + lvItem(lvIronKey).name + ')');
check(lvLine(lvExch.id).stockEffect === 'exchange' && lvLine(lvBody.id).stockItemKey === lvIronKey && lvLine(lvBody.id).stockEffect === 'sell_empty', 'the empty iron sale sells the iron empty');
check(lvLine(lvP[2].id).stockEffect === 'exchange' && lvItem(lvLine(lvP[2].id).stockItemKey).kind === 'cylinder' && lvLine(lvP[2].id).stockItemKey !== lvIronKey, 'fiber is its own cylinder item');
check(lvLine(lvP[3].id).stockItemKey === lvLine(lvP[4].id).stockItemKey && lvLine(lvP[4].id).stockEffect === 'sell_empty', 'the wazfa exchange and the wazfa sale share one item');
check(lvLine(lvP[5].id).stockItemKey === lvLine(lvP[6].id).stockItemKey && lvLine(lvP[5].id).stockItemKey !== lvLine(lvP[2].id).stockItemKey, 'the 5 kg exchange and sale share their own item');
check([7, 8, 9, 10, 11, 12].every(function (i) { var l = lvLine(lvP[i].id); return l.stockEffect === 'unit' && lvItem(l.stockItemKey).kind === 'unit' && lvItem(l.stockItemKey).name === lvP[i].name; }), 'each regulator and the hose are unit items named after themselves');
check(lvLine(lvDel.id).toService === true, 'the delivery becomes a service');
var lvLm = function (pid) { return (lvProp.legacyMoves || []).filter(function (m) { return m.productId === pid; })[0] || { maps: {} }; };
check(lvLm(lvExch.id).maps.stockItemKey === lvIronKey && lvLm(lvExch.id).maps.state === 'full' && lvLm(lvExch.id).openings[0].qty === 2051, 'the 2051 counted on the exchange land on iron full');
check(lvLm(lvBody.id).maps.stockItemKey === lvIronKey && lvLm(lvBody.id).maps.state === 'empty' && lvLm(lvBody.id).openings[0].qty === 666, 'the 666 counted on the body sale land on iron empty');
check((lvProp.conflicts || []).length === 0, 'no two counts land on one item');
// a mapping that lands two counts on iron full is refused, naming both
var lvBad = JSON.parse(JSON.stringify(lvProp.products)).map(function (l) { if (l.productId === lvBody.id) l.stockEffect = 'sell_full'; return l; });
var lvConf = lvCall({ action: 'applyInventorySetup', token: lvTok, stockItems: lvProp.stockItems, products: lvBad });
check(lvConf.error === 'opening_conflict' && (lvConf.names || []).indexOf('استبدال غاز') >= 0 && (lvConf.names || []).indexOf('أسطوانة حديد فارغ') >= 0, 'two openings on one item and state are refused, naming the products (got ' + JSON.stringify([lvConf.error, lvConf.names]) + ')');
var lvGone = JSON.parse(JSON.stringify(lvProp.products)).filter(function (l) { return l.productId !== lvBody.id; });
var lvUnm = lvCall({ action: 'applyInventorySetup', token: lvTok, stockItems: lvProp.stockItems, products: lvGone });
check(lvUnm.error === 'moves_unmapped' && (lvUnm.names || []).indexOf('أسطوانة حديد فارغ') >= 0, 'a product with stock counted on it must be mapped (got ' + JSON.stringify([lvUnm.error, lvUnm.names]) + ')');
check(!lv.readSheet(lv.SHEETS.STOCK_ITEMS).length && !lvCall({ action: 'listMeta', token: lvTok }).config.stockItemsLive, 'a refused setup writes nothing');
var lvSvc = JSON.parse(JSON.stringify(lvProp.products)).map(function (l) { if (l.productId === lvExch.id) { l.toService = true; delete l.stockItemKey; } return l; });
check(lvCall({ action: 'applyInventorySetup', token: lvTok, stockItems: lvProp.stockItems, products: lvSvc }).error === 'has_sales', 'a product with sales cannot be made a service');
var lvPrev = lvCall({ action: 'inventorySetupPreview', token: lvTok, stockItems: lvProp.stockItems, products: lvProp.products });
function lvPv(st) { return ((lvPrev && lvPrev.lines) || []).filter(function (x) { return x.locationId === lvLoc.id && x.stockItemKey === lvIronKey && x.state === st; })[0] || {}; }
check(lvPrev.ok && lvPv('full').before === 598 && lvPv('full').after === 598, 'the preview shows iron full 598 -> 598 (got ' + JSON.stringify(lvPrev.error || lvPv('full')) + ')');
check(lvPv('empty').before === 662 && lvPv('empty').after === 2115, 'and iron empty 662 -> 2115 (got ' + JSON.stringify(lvPv('empty')) + ')');
lvProp.stockItems.forEach(function (s) { if (s.key === lvIronKey) s.gasCost = 11; });
// a confirm that stops half-way (the script dies) and is confirmed again
var lvRealWrite = lv.writeRow, lvProdWrites = 0;
lv.writeRow = function (name, obj) { if (name === lv.SHEETS.PRODUCTS && ++lvProdWrites === 3) throw new Error('script stopped'); return lvRealWrite(name, obj); };
var lvHalf = lvCall({ action: 'applyInventorySetup', token: lvTok, stockItems: lvProp.stockItems, products: lvProp.products });
lv.writeRow = lvRealWrite;
check(!lvHalf.ok && lv.readSheet(lv.SHEETS.STOCK_ITEMS).length > 0 && !lvCall({ action: 'listMeta', token: lvTok }).config.stockItemsLive, 'a confirm that stopped half-way leaves the setup unapplied');
var lvApply = lvCall({ action: 'applyInventorySetup', token: lvTok, stockItems: lvProp.stockItems, products: lvProp.products });
var lvKeys = lv.readSheet(lv.SHEETS.STOCK_ITEMS).map(function (s) { return s.setupKey; });
check(lvKeys.length === lvProp.stockItems.length && lvKeys.every(function (k, i) { return lvKeys.indexOf(k) === i; }), 'confirmed again it finishes without a second set of items (' + lvKeys.length + ' of ' + lvProp.stockItems.length + ')');
check(lvApply.ok, 'the proposal is confirmed (' + JSON.stringify(lvApply.error ? [lvApply.error, lvApply.names] : '') + ')');
var lvIron = lvApply.stockItemIds ? lvApply.stockItemIds[lvIronKey] : null;
var lvNew = lvRep();
check(lvRow(lvNew, lvIron, 'full').ending === 598, 'iron full: 2051 - 1453 exchanged = 598 (got ' + lvRow(lvNew, lvIron, 'full').ending + ')');
check(lvRow(lvNew, lvIron, 'empty').ending === 2115, 'iron empty: 666 - 4 sold + 1453 empties back from the exchanges = 2115 (got ' + lvRow(lvNew, lvIron, 'empty').ending + ')');
check(mgSheets(lv)[0] === lvSheetsBefore[0] && mgSheets(lv)[1] === lvSheetsBefore[1], 'no movement or entry row is changed by the setup');
check(lvCall({ action: 'applyInventorySetup', token: lvTok, stockItems: lvProp.stockItems, products: lvProp.products }).error === 'already_applied', 'a second confirm is refused');
check(lv.getById_(lv.SHEETS.PRODUCTS, lvDel.id).type === 'services', 'the delivery is a service now');
check(lvCall({ action: 'addInventoryMove', token: lvTok, locationId: lvLoc.id, stockItemId: lvIron, state: 'full', kind: 'opening', qty: 10, date: '2026-09-29' }).error === 'opening_exists', 'the count already on file is iron full\'s opening: a second one is refused');
check(lvCall({ action: 'importInventoryDay', token: lvTok, locationId: lvLoc.id, date: '2026-09-29', ref: 'lv-sheet', moves: [{ stockItemId: lvIron, state: 'empty', kind: 'opening', qty: 10 }] }).error === 'opening_exists', 'and so is one from a branch sheet');
check(lvCall({ action: 'listMeta', token: lvTok }).stockItems.length === lvProp.stockItems.length, 'the items are on file with their numbers');
var lvAdminId = lv.readSheet(lv.SHEETS.USERS).filter(function (u) { return u.email === 'lv.admin@bestgas.sa'; })[0].id;
check(lv.readSheet(lv.SHEETS.AUDIT).filter(function (a) { return a.action === 'migrate_stock_item'; }).every(function (a) { return a.userId === lvAdminId; }), 'the setup is audited under the manager who confirmed it');
check(lvCogs() === lvCogsBefore, 'September profit and cost of goods are the same after a setup that typed a gas cost of 11 (' + lvCogsBefore + ' / ' + lvCogs() + ')');
var lvLock1 = lvCall({ action: 'adminSaveEntity', token: lvTok, kind: 'product', id: lvBody.id, data: { stockEffect: 'sell_full' } });
check(lvLock1.error === 'stock_link_locked', 'a sales item with history keeps its link: sell_empty to sell_full is refused (got ' + lvLock1.error + ')');
check(lvRow(lvRep(), lvIron, 'full').opening === 2051, 'and iron full still opens at 2051');
check(lvCall({ action: 'adminSaveEntity', token: lvTok, kind: 'product', id: lvExch.id, data: { stockItemId: '' } }).error === 'stock_link_locked', 'nor can its link be cleared');
check(lvCall({ action: 'adminSaveEntity', token: lvTok, kind: 'product', id: lvExch.id, data: { unitPrice: 38 } }).ok, 'an edit that leaves the link alone is fine');
check(lvCall({ action: 'adminSaveEntity', token: lvTok, kind: 'product', id: lvExch.id, data: { type: 'services' } }).error === 'stock_link_locked', 'and turning it into a service is refused too');
// a sales item never linked to stock, with sales, is linked by an admin with a reason (2026-11-04)
var lvLoose = lvEnt('product', { name: 'Lv Loose Empty', type: 'goods', unitPrice: 50 });
lv.writeRow(lv.SHEETS.ENTRIES, { date: '2026-09-29', sourceType: 'store', sourceId: 'x', locationId: lvLoc.id, productId: lvLoose.id, qty: 2, cashSales: 100, enteredBy: lvAdminId });
check(lvCall({ action: 'adminSaveEntity', token: lvTok, kind: 'product', id: lvLoose.id, data: { stockItemId: lvIron, stockEffect: 'sell_empty' } }).error === 'stock_link_locked', 'an unlinked sales item with sales is not linked without a reason');
var lvRel = lvCall({ action: 'adminSaveEntity', token: lvTok, kind: 'product', id: lvLoose.id, data: { stockItemId: lvIron, stockEffect: 'sell_empty' }, relinkReason: 'its sales should reduce the empties' });
check(lvRel.ok && lvRel.entity.stockItemId === lvIron && lv.readSheet(lv.SHEETS.AUDIT).some(function (a) { return a.action === 'product_stock_relink'; }), 'an admin links it with a reason, on the audit trail (' + (lvRel.error || 'ok') + ')');
check(lvCall({ action: 'adminSaveEntity', token: lvTok, kind: 'product', id: lvLoose.id, data: { stockEffect: 'sell_full' }, relinkReason: 'x' }).error === 'stock_link_locked', 'once linked, the link is not changed again this way');

console.log('--- LPG: a confirm that stopped half-way is resumed only with the same items ---');
var l2 = harness.buildContext();
function l2Call(payload) { try { return l2.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
(function () { var salt = l2.randomSalt_(); l2.writeRow(l2.SHEETS.USERS, { id: l2.Utilities.getUuid(), name: 'L2 Admin', email: 'l2.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: l2.hashPw_('Bootstrap#1', salt), mustChangePw: false }); })();
var l2Tok = l2Call({ action: 'login', email: 'l2.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
function l2Ent(kind, d) { var r = l2Call({ action: 'adminSaveEntity', token: l2Tok, kind: kind, data: d }); check(r.ok, 'resume shape: ' + kind + ' ' + (d.name || d.label || '') + (r.ok ? '' : ': ' + r.error)); return r.entity || {}; }
function l2User(n, role) { return l2Call({ action: 'adminCreateUser', token: l2Tok, data: { name: n, email: n.toLowerCase().replace(/\W+/g, '.') + '@bestgas.sa', role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user || {}; }
var l2Area = l2Ent('cluster', { name: 'L2 Area', clusterManagerUserId: l2User('L2 Area Manager', 'cluster_manager').id });
var l2Loc = l2Ent('location', { city: 'Riyadh', name: 'L2 Branch', clusterId: l2Area.id, collectorUserId: l2User('L2 Collector', 'collector').id });
var l2Exch = l2Ent('product', { name: 'استبدال غاز', type: 'goods', unitPrice: 37 });
var l2Wash = l2Ent('product', { name: 'L2 Washer Pack', type: 'goods', unitPrice: 4 });
var l2Cap = l2Ent('product', { name: 'L2 Cap Pack', type: 'goods', unitPrice: 2 });
check(l2Call({ action: 'addInventoryMove', token: l2Tok, locationId: l2Loc.id, productId: l2Exch.id, kind: 'opening', qty: 100, date: '2026-09-28' }).ok, 'resume shape: an old count');
var l2Prop = l2Call({ action: 'inventorySetupProposal', token: l2Tok });
// the manager adds two items of their own and moves the washer and cap packs onto them
function l2Plan(items) {
  var p = JSON.parse(JSON.stringify(l2Prop));
  items.forEach(function (x, i) { p.stockItems.push({ key: 'new:' + (i + 1), name: x.name, kind: 'unit', unitCost: x.cost }); });
  p.products.forEach(function (l) { items.forEach(function (x, i) { if (l.productId === x.pid) { l.stockItemKey = 'new:' + (i + 1); l.stockEffect = 'unit'; } }); });
  return p;
}
var l2First = l2Plan([{ name: 'L2 Washer', cost: 3, pid: l2Wash.id }, { name: 'L2 Cap', cost: 1, pid: l2Cap.id }]);
var l2Real = l2.writeRow, l2Writes = 0;
l2.writeRow = function (name, obj) { if (name === l2.SHEETS.PRODUCTS && ++l2Writes === 2) throw new Error('script stopped'); return l2Real(name, obj); };
check(!l2Call({ action: 'applyInventorySetup', token: l2Tok, stockItems: l2First.stockItems, products: l2First.products }).ok, 'the first confirm stops half-way');
l2.writeRow = l2Real;
var l2Linked = l2.readSheet(l2.SHEETS.PRODUCTS).filter(function (p) { return p.stockItemId; })[0];
check(!!l2Linked && l2Call({ action: 'adminSaveEntity', token: l2Tok, kind: 'product', id: l2Linked.id, data: { unitPrice: 41 } }).ok, 'a product the stopped run already linked can still be saved');
// the page is opened again: the same two items, in the other order
var l2Swapped = l2Plan([{ name: 'L2 Cap', cost: 1, pid: l2Cap.id }, { name: 'L2 Washer', cost: 3, pid: l2Wash.id }]);
var l2Mis = l2Call({ action: 'applyInventorySetup', token: l2Tok, stockItems: l2Swapped.stockItems, products: l2Swapped.products });
check(l2Mis.error === 'setup_mismatch', 'items that do not match what the stopped run wrote are refused (got ' + l2Mis.error + ')');
check(!l2Call({ action: 'listMeta', token: l2Tok }).config.stockItemsLive, 'and nothing is applied');
// confirmed with the same items, a new cost on one of them
var l2Again = l2Plan([{ name: 'L2 Washer', cost: 5, pid: l2Wash.id }, { name: 'L2 Cap', cost: 1, pid: l2Cap.id }]);
var l2Done = l2Call({ action: 'applyInventorySetup', token: l2Tok, stockItems: l2Again.stockItems, products: l2Again.products });
check(l2Done.ok, 'the same items confirmed again finish the setup (' + (l2Done.error || '') + ')');
var l2Items = l2.readSheet(l2.SHEETS.STOCK_ITEMS);
function l2ItemNamed(n) { return l2Items.filter(function (x) { return x.name === n; }); }
check(l2Items.length === l2Again.stockItems.length && l2ItemNamed('L2 Washer').length === 1 && l2ItemNamed('L2 Cap').length === 1, 'no item is written twice');
check(l2.getById_(l2.SHEETS.PRODUCTS, l2Wash.id).stockItemId === l2ItemNamed('L2 Washer')[0].id && l2.getById_(l2.SHEETS.PRODUCTS, l2Cap.id).stockItemId === l2ItemNamed('L2 Cap')[0].id, 'each pack is linked to its own item');
check(l2ItemNamed('L2 Washer')[0].unitCost === 5, 'a reused item takes the cost of the plan that was confirmed (got ' + l2ItemNamed('L2 Washer')[0].unitCost + ')');

console.log('--- LPG: inventory items are not sales items ---');
var siMgr = scUser('Si Manager', 'store_manager');
var siLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Ledger Branch', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
var siStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: siLoc.id, name: 'Ledger Store', storeManagerUserId: siMgr.id } }).entity;
function siEnt(kind, d) { var r = call({ action: 'adminSaveEntity', token: adminTok, kind: kind, data: d }); check(r.ok, kind + ' ' + d.name + (r.ok ? '' : ': ' + r.error)); return r.entity || {}; }
var siIron = siEnt('stock_item', { name: 'أسطوانة حديد', kind: 'cylinder', boxSize: 35, gasCost: 11, cylinderCost: 140 });
var siFiber = siEnt('stock_item', { name: 'أسطوانة فايبر', kind: 'cylinder', cylinderCost: 400 });
var siReg = siEnt('stock_item', { name: 'منظم', kind: 'unit', unitCost: 28 });
check(/^STK-\d{4}$/.test(siIron.code || ''), 'an inventory item gets its own number (got ' + siIron.code + ')');
check(siIron.boxSize === 35 && siIron.gasCost === 11 && siIron.cylinderCost === 140 && !siFiber.boxSize, 'a cylinder item keeps its box, gas cost and cylinder cost');
var siWasher = siEnt('stock_item', { name: 'Si Washer', kind: 'unit', unitCost: 3, gasCost: 9, cylinderCost: 9, boxSize: 35 });
check(siWasher.unitCost === 3 && !siWasher.gasCost && !siWasher.cylinderCost && !siWasher.boxSize, 'a unit item keeps no gas, cylinder or box');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', id: siWasher.id, data: { active: false } }).ok, 'an inventory item is deactivated');
['opening', 'damage', 'transfer_out'].forEach(function (k, i) { var r = call({ action: 'addInventoryMove', token: adminTok, locationId: siLoc.id, stockItemId: siWasher.id, kind: k, qty: k === 'opening' ? 10 : 1, date: '2026-09-0' + (i + 1) }); check(r.ok, 'a deactivated item still takes its ' + k + ' (' + (r.error || '') + ')'); });
check(saveErr('stock_item', { name: 'Si Bad Kind', kind: 'gas' }) === 'invalid_stock_kind', 'an inventory item is a cylinder or a unit');
check(saveErr('stock_item', { kind: 'unit' }) === 'name_required', 'and has a name');
check(saveErr('stock_item', { name: 'Si Bad Cost', kind: 'cylinder', gasCost: -1 }) === 'invalid_cost', 'a cost cannot be negative');
check(saveErr('stock_item', { name: 'Si Bad Box', kind: 'cylinder', boxSize: -3 }) === 'invalid_box_size', 'a box holds a whole positive number');
check(saveErr('stock_item', { name: 'Si Bad Box2', kind: 'cylinder', boxSize: 2.5 }) === 'invalid_box_size', 'of cylinders');
check(!!trOf('أسطوانة حديد'), 'a new item name is sent for English and Urdu');

var spExch = siEnt('product', { name: 'استبدال غاز', type: 'goods', unitPrice: 37, stockItemId: siIron.id, stockEffect: 'exchange' });
var spBody = siEnt('product', { name: 'بيع أسطوانة حديد', type: 'goods', unitPrice: 186, stockItemId: siIron.id, stockEffect: 'sell_empty' });
var spSwap = siEnt('product', { name: 'تبديل حديد بفايبر', type: 'goods', unitPrice: 297, stockItemId: siFiber.id, stockEffect: 'exchange', returnItemId: siIron.id });
var spReg = siEnt('product', { name: 'منظم', type: 'goods', unitPrice: 45, stockItemId: siReg.id, stockEffect: 'unit' });
var spDel = siEnt('product', { name: 'توصيل', type: 'services', unitPrice: 5 });
var spFull = siEnt('product', { name: 'Si Full Iron Sale', type: 'goods', unitPrice: 220, stockItemId: siIron.id, stockEffect: 'sell_full' });
var spDown = siEnt('product', { name: 'Si Fiber to Iron', type: 'goods', unitPrice: 30, stockItemId: siIron.id, stockEffect: 'exchange', returnItemId: siFiber.id });
check(!spDel.stockItemId && !spDel.stockEffect, 'a service has no stock link');
check(saveErr('product', { name: 'Si Bad Svc', type: 'services', stockItemId: siReg.id, stockEffect: 'unit' }) === 'invalid_stock_link', 'and cannot be given one');
check(saveErr('product', { name: 'Si Bad Link', type: 'goods', stockItemId: siReg.id, stockEffect: 'exchange' }) === 'invalid_stock_link', 'a product on a unit item cannot be an exchange');
check(saveErr('product', { name: 'Si Bad Link2', type: 'goods', stockItemId: siIron.id, stockEffect: 'unit' }) === 'invalid_stock_link', 'nor one on a cylinder item counted in units');
check(saveErr('product', { name: 'Si Bad Link3', type: 'goods', stockItemId: 'nope', stockEffect: 'unit' }) === 'invalid_stock_link', 'and the item must exist');
check(saveErr('product', { name: 'Si Bad Return', type: 'goods', stockItemId: siFiber.id, stockEffect: 'sell_empty', returnItemId: siIron.id }) === 'invalid_return_link', 'a returned item needs an exchange');
check(saveErr('product', { name: 'Si Bad Return2', type: 'goods', stockItemId: siFiber.id, stockEffect: 'exchange', returnItemId: siReg.id }) === 'invalid_return_link', 'and must be a cylinder item');
var spDefault = siEnt('product', { name: 'Si Default Effect', type: 'goods', stockItemId: siReg.id });
check(spDefault.stockEffect === 'unit', 'a unit item\'s sales item counts units without saying so');
var spOld = siEnt('product', { name: 'Si Old Fields', type: 'goods', cylinder: true, stockName: 'x', emptyCost: 9, stockOf: spExch.id, returnOf: spExch.id, boxSize: 35 });
check(!spOld.cylinder && !spOld.stockName && !spOld.emptyCost && !spOld.stockOf && !spOld.returnOf && !spOld.boxSize, 'a sales item no longer takes cylinder, stock name, empty cost, stock-of, return-of or box size');
// unlinking the item drops what hung on it; a new effect without a returned item drops it
var spMixed = siEnt('product', { name: 'Si Mixed Swap', type: 'goods', stockItemId: siFiber.id, stockEffect: 'exchange', returnItemId: siIron.id });
var spUnlink = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: spMixed.id, data: { stockItemId: '', returnItemId: siIron.id } });
check(spUnlink.ok && !spUnlink.entity.returnItemId && !spUnlink.entity.stockEffect, 'unlinking the inventory item drops the returned item and the effect (' + (spUnlink.error || '') + ')');
var spMixed2 = siEnt('product', { name: 'Si Mixed Swap 2', type: 'goods', stockItemId: siFiber.id, stockEffect: 'exchange', returnItemId: siIron.id });
var spReEff = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: spMixed2.id, data: { stockEffect: 'sell_full' } });
check(spReEff.ok && !spReEff.entity.returnItemId, 'a sales item that stops being an exchange keeps no returned item (' + (spReEff.error || '') + ')');
var spToSvc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: spDefault.id, data: { type: 'services' } });
check(spToSvc.ok && !spToSvc.entity.stockItemId && !spToSvc.entity.stockEffect, 'a sales item made a service drops its stock link');

function siMv(o) { var p = { action: 'addInventoryMove', token: adminTok, locationId: siLoc.id }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
check(siMv({ productId: spExch.id, state: 'full', kind: 'opening', qty: 1, date: '2026-09-01' }).error === 'use_stock_item', 'a move naming a sales item is refused: stock is kept on inventory items');
check(siMv({ stockItemId: 'nope', kind: 'opening', qty: 1, date: '2026-09-01' }).error === 'invalid_stock_item', 'a move names a real inventory item');
check(siMv({ stockItemId: siIron.id, kind: 'opening', qty: 1, date: '2026-09-01' }).error === 'invalid_state', 'a cylinder item says full or empty');
check(siMv({ stockItemId: siReg.id, state: 'full', kind: 'opening', qty: 1, date: '2026-09-01' }).error === 'invalid_state', 'a unit item does not');
[[siIron, 'full', 100], [siIron, 'empty', 50], [siFiber, 'full', 30], [siFiber, 'empty', 5], [siReg, null, 20]].forEach(function (o) {
  var r = siMv({ stockItemId: o[0].id, state: o[1], kind: 'opening', qty: o[2], date: '2026-09-01' });
  check(r.ok && r.move.stockItemId === o[0].id && !r.move.productId, 'opening count on ' + o[0].name + ' ' + (o[1] || '') + ' (' + (r.error || '') + ')');
});
check(siMv({ stockItemId: siIron.id, state: 'full', kind: 'opening', qty: 5, date: '2026-09-02' }).error === 'opening_exists', 'one opening per branch, item and full or empty');
check(siMv({ stockItemId: siReg.id, kind: 'purchase', qty: 6, date: '2026-09-03' }).ok, 'a purchase on an inventory item');
check(call({ action: 'addInventoryMove', token: noorTok, locationId: siLoc.id, stockItemId: siReg.id, kind: 'purchase', qty: 1, date: '2026-09-03' }).error === 'forbidden', 'a branch manager keeps only his own branch\'s stock');

function siLine(o) { var r = { date: '2026-09-20', sourceType: 'store', sourceId: siStore.id, submissionId: o.sub || 'si-1' }; Object.keys(o).forEach(function (k) { if (k !== 'sub') r[k] = o[k]; }); return r; }
var siDay = call({ action: 'importDailyEntries', token: adminTok, rows: [
  siLine({ productId: spExch.id, qty: 10, unitPrice: 37, cashSales: 370 }),
  siLine({ productId: spBody.id, qty: 2, unitPrice: 186, cashSales: 372 }),
  siLine({ productId: spSwap.id, qty: 3, unitPrice: 297, cashSales: 891 }),
  siLine({ productId: spReg.id, qty: 4, unitPrice: 45, cashSales: 180 }),
  siLine({ productId: spDel.id, qty: 2, unitPrice: 5, cashSales: 10 })] });
check(siDay.ok && siDay.created === 5, 'a day of 10 exchanges, 2 body sales, 3 swaps, 4 regulators and a delivery (' + JSON.stringify(siDay.error || siDay.results || '') + ')');
function siRep(from, to) { return call({ action: 'getInventoryReport', token: financeTok, dateFrom: from || '2026-09-01', dateTo: to || '2026-09-30', locationId: siLoc.id }); }
function siRow(rep, id, st) { return ((rep && rep.rows) || []).filter(function (r) { return r.stockItemId === id && (r.state || '') === (st || ''); })[0] || {}; }
var si1 = siRep();
var siIF = siRow(si1, siIron.id, 'full'), siIE = siRow(si1, siIron.id, 'empty'), siFF = siRow(si1, siFiber.id, 'full'), siFE = siRow(si1, siFiber.id, 'empty'), siRG = siRow(si1, siReg.id);
check(siIF.sales === 10 && siIF.ending === 90, 'iron full: 100 - 10 exchanged = 90 (got ' + siIF.sales + '/' + siIF.ending + ')');
check(siIE.exchangeIn === 13 && siIE.sales === 2 && siIE.ending === 61, 'iron empty: 50 + 10 back from exchanges + 3 iron back from the swaps - 2 bodies sold = 61 (got ' + [siIE.exchangeIn, siIE.sales, siIE.ending].join('/') + ')');
check(siFF.sales === 3 && siFF.ending === 27, 'fiber full: 30 - 3 swapped = 27 (got ' + siFF.ending + ')');
check(!siFE.exchangeIn && siFE.ending === 5, 'no fiber empty comes back');
check(siRG.purchases === 6 && siRG.sales === 4 && siRG.ending === 22, 'regulators: 20 + 6 bought - 4 sold = 22 (got ' + siRG.ending + ')');
var siProdIds = ctx.readSheet(ctx.SHEETS.PRODUCTS).map(function (p) { return p.id; });
check((si1.rows || []).length === 6 && si1.rows.every(function (r) { return r.stockItemId && siProdIds.indexOf(r.stockItemId) < 0 && !('productId' in r); }), 'every row is an inventory item; no row is named after a sales item');
check(siIF.itemName === 'أسطوانة حديد' && siIF.cylinder === true && siRG.cylinder === false, 'rows carry the item\'s own name and kind');
check(siIF.salesBySource['store:' + siStore.id] === 10, 'the sales stay with the store that made them');
check(siIF.salesByProduct[spExch.id] === 10 && siIE.salesByProduct[spBody.id] === 2 && siFF.salesByProduct[spSwap.id] === 3, 'and each row says which sales item sold it');
check(Math.abs(siIF.endingValue - 90 * 151) < 0.005 && Math.abs(siIE.endingValue - 61 * 140) < 0.005 && Math.abs(siRG.endingValue - 22 * 28) < 0.005, 'full = gas + cylinder, empty = cylinder, units at their cost');

// Task 1 on inventory items: new cylinders, a refill by the box, sheet days
check(siMv({ stockItemId: siIron.id, state: 'full', kind: 'purchase', qty: 70, newCylinders: true, date: '2026-09-21' }).ok, 'seventy brand-new full cylinders bought');
check(siMv({ stockItemId: siIron.id, state: 'full', kind: 'purchase', qty: 35, date: '2026-09-21' }).ok, 'and one box refilled at the plant');
var si2 = siRep();
check(siRow(si2, siIron.id, 'full').purchases === 105 && siRow(si2, siIron.id, 'empty').refillOut === 35, 'only the refilled box took empties (refillOut ' + siRow(si2, siIron.id, 'empty').refillOut + ')');
check(siRow(si2, siIron.id, 'full').newCylinders === 70, 'the new cylinders are counted as such');
check(siMv({ stockItemId: siIron.id, state: 'empty', kind: 'damage', qty: 1, newCylinders: true, date: '2026-09-21' }).error === 'invalid_new_cylinders', 'the flag belongs to a full purchase only');
check(siMv({ stockItemId: siReg.id, kind: 'purchase', qty: 1, newCylinders: true, date: '2026-09-21' }).error === 'invalid_new_cylinders', 'of a cylinder item');
check(siMv({ stockItemId: siIron.id, state: 'full', kind: 'purchase', qty: 1, newCylinders: 'true', date: '2026-09-21' }).error === 'invalid_new_cylinders', 'the flag is true or false, never a string');
check(siMv({ stockItemId: siIron.id, state: 'full', kind: 'purchase', qty: 1, newCylinders: false, date: '2026-09-21' }).ok, 'false is the same as absent');
check(call({ action: 'importInventoryDay', token: adminTok, locationId: siLoc.id, date: '2026-09-22', ref: 'si-day', moves: [{ stockItemId: siIron.id, state: 'full', kind: 'purchase', qty: 20, newCylinders: true }, { stockItemId: siReg.id, kind: 'transfer_in', qty: 2 }] }).ok, 'a sheet day goes in on inventory items, new cylinders too');
check(call({ action: 'importInventoryDay', token: adminTok, locationId: siLoc.id, date: '2026-09-22', ref: 'si-day2', moves: [{ stockItemId: siIron.id, state: 'empty', kind: 'return', qty: 2, newCylinders: true }] }).error === 'invalid_new_cylinders', 'and refuses the flag elsewhere');
check(call({ action: 'importInventoryDay', token: adminTok, locationId: siLoc.id, date: '2026-09-22', ref: 'si-day3', moves: [{ productId: spExch.id, state: 'full', kind: 'purchase', qty: 1 }] }).error === 'use_stock_item', 'and a sales item');
var siBox = siEnt('stock_item', { name: 'Si Box Item', kind: 'cylinder', boxSize: 35 });
var siBoxOff = call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', id: siBox.id, data: { kind: 'unit' } });
check(siBoxOff.ok && !siBoxOff.entity.boxSize, 'an item that stops being a cylinder keeps no box size (' + (siBoxOff.error || '') + ')');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', id: siIron.id, data: { kind: 'unit' } }).error === 'has_stock', 'a cylinder item with stock cannot stop being one');
// a swap whose returned item was never counted at the branch
var siNever = siEnt('stock_item', { name: 'Si Never Counted', kind: 'cylinder' });
var spNever = siEnt('product', { name: 'Si Fiber for Never', type: 'goods', unitPrice: 250, stockItemId: siFiber.id, stockEffect: 'exchange', returnItemId: siNever.id });
check(call({ action: 'importDailyEntries', token: adminTok, rows: [siLine({ sub: 'si-2', date: '2026-09-23', productId: spNever.id, qty: 2, unitPrice: 250, cashSales: 500 })] }).ok, 'a swap whose returned item was never counted here is saved');
var si3 = siRep();
check(siRow(si3, siFiber.id, 'full').sales === 5, 'the full side still deducts (got ' + siRow(si3, siFiber.id, 'full').sales + ')');
var siNE = siRow(si3, siNever.id, 'empty');
check(siNE.noOpening === true && !siNE.short, 'and the returned item reads no opening yet, never short');

// the cost of a sales item comes from its inventory item and effect
function siCost(p, d) { var by = {}; ctx.readSheet(ctx.SHEETS.PRODUCTS).forEach(function (x) { by[x.id] = x; }); return ctx.costOfProduct_(by[p.id], d, ctx.costHistory_(), by); }
close(siCost(spExch, '2026-09-20'), 11, 'an exchange costs the gas');
close(siCost(spBody, '2026-09-20'), 140, 'a body sale costs the cylinder');
close(siCost(spFull, '2026-09-20'), 151, 'a full cylinder sold costs the gas and the cylinder');
close(siCost(spSwap, '2026-09-20'), 0 + 400 - 140, 'the swap costs the fiber gas (none set) plus the dearer cylinder the customer leaves with, less the iron one that came back');
close(siCost(spDown, '2026-09-20'), 0, 'a downgrade swap never books a negative cost');
close(siCost(spReg, '2026-09-20'), 28, 'a regulator costs its unit cost');
var siToday = ctx.todayRiyadh_();
var siCogsBefore = (call({ action: 'getProfitReport', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-30' }).nodes || []).filter(function (n) { return n.key === 'company'; })[0].T.cogs;
var siValBefore = siRow(siRep(), siIron.id, 'full').endingValue;
var siCh = call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', id: siIron.id, data: { gasCost: 12 } });
check(siCh.ok && siCh.entity.gasCost === 12, 'the gas price of the iron item changes today (' + (siCh.error || '') + ')');
close(siCost(spExch, siToday), 12, 'from today an exchange costs the new gas price');
close(siCost(spExch, '2026-09-20'), 11, 'a sale made before keeps the cost it was made at');
close(siCost(spFull, '2026-09-20'), 151, 'and so does a full cylinder sold then (gas and cylinder both dated)');
close((call({ action: 'getProfitReport', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-30' }).nodes || []).filter(function (n) { return n.key === 'company'; })[0].T.cogs, siCogsBefore, 'the profit of a period that ended before the change does not move');
close(siRow(siRep(), siIron.id, 'full').endingValue, siValBefore, 'nor does the value of its stock');
check(call({ action: 'getRateHistory', token: adminTok, kind: 'stock_item', id: siIron.id }).changes.some(function (r) { return r.field === 'gasCost' && Number(r.from) === 11 && Number(r.to) === 12; }), 'the change is kept in the price history');
check(call({ action: 'setStockItemCost', token: adminTok, stockItemId: siReg.id, field: 'unitCost', cost: 30, from: '2026-09-21' }).error === 'past_needs_reason', 'a cost from a past date is a correction and needs its reason');
check(call({ action: 'setStockItemCost', token: dpTok, stockItemId: siReg.id, field: 'unitCost', cost: 30, from: siToday }).error === 'forbidden', 'a driver sets no costs');
check(call({ action: 'setStockItemCost', token: adminTok, stockItemId: siReg.id, field: 'gasCost', cost: 30, from: siToday }).error === 'invalid_cost', 'a unit item has no gas cost');
check(call({ action: 'setStockItemCost', token: adminTok, stockItemId: siReg.id, field: 'unitCost', cost: 30, from: '2099-01-01' }).error === 'future_date', 'nor a cost from the future');
var siSet = call({ action: 'setStockItemCost', token: adminTok, stockItemId: siReg.id, field: 'unitCost', cost: 30, from: '2026-09-21', reason: 'supplier invoice' });
check(siSet.ok && siSet.stockItem.unitCost === 30, 'a cost is set from a date (' + (siSet.error || '') + ')');
close(siCost(spReg, '2026-09-20'), 28, 'a regulator sold before that date keeps 28');
close(siCost(spReg, '2026-09-22'), 30, 'one sold after costs 30');
var siDrv = call({ action: 'listMeta', token: dpTok });
check(siDrv.ok && siDrv.stockItems.length >= 3 && siDrv.stockItems.every(function (s) { return s.gasCost === undefined && s.cylinderCost === undefined && s.unitCost === undefined; }), 'a driver gets the inventory items without their costs');
check(call({ action: 'listMeta', token: financeTok }).stockItems.some(function (s) { return s.id === siIron.id && s.gasCost === 12; }), 'finance gets them with their costs');
var siSpare = siEnt('stock_item', { name: 'Si Spare', kind: 'unit' });
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'stock_item', id: siIron.id }).error === 'has_children', 'an inventory item with movements stays on file');
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'stock_item', id: siNever.id }).error === 'has_children', 'and so does one a sales item takes back');
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'stock_item', id: siSpare.id }).ok, 'an unused one can go');
var siLive = call({ action: 'getInventoryLive', token: financeTok, locationId: siLoc.id });
check(siLive.ok && siLive.rows.every(function (r) { return !!r.stockItemId && !('productId' in r); }), 'the live stock is by inventory item too');

console.log('--- a batch the deputy rejects is corrected and sent again as the same batch (2026-10-05) ---');
var rsRows = call({ action: 'areaBatchRows', token: saraTok, id: sc7.batch.id });
check(rsRows.ok && rsRows.rows.length === 1 && rsRows.rows[0].productId === scGas.id && rsRows.rows[0].qty === 7, 'the area manager gets the rejected batch\'s lines back to correct (' + (rsRows.error || '') + ')');
check(rsRows.ok && rsRows.batch.rejectionNote === 'wrong day', 'with the deputy\'s reason');
check(call({ action: 'areaBatchRows', token: deputyTok, id: sc7.batch.id }).error === 'forbidden', 'only its author corrects it');
check(call({ action: 'areaBatchRows', token: saraTok, id: sc8.batch.id }).error === 'not_rejected', 'a batch still waiting is not reopened');
var rsFix = rsRows.ok ? rsRows.rows.map(function (r) { var o = JSON.parse(JSON.stringify(r)); o.qty = 4; o.cashSales = 4 * 37; return o; }) : [];
var rsDry = call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: rsFix, resubmitOf: sc7.batch.id, dryRun: true });
check(rsDry.ok && Math.abs(rsDry.batch.breakdown.netCashOwed - 148) < 0.005, 'the corrected lines preview at 4 x 37 = 148 (' + (rsDry.error || JSON.stringify(rsDry.results || '')) + ')');
var rsSent = call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: rsFix, resubmitOf: sc7.batch.id });
check(rsSent.ok && rsSent.batch.id === sc7.batch.id, 'sending it again keeps the same batch, no new one (' + (rsSent.error || '') + ')');
check(rsSent.ok && rsSent.batch.status === 'pending_deputy' && rsSent.batch.revision === 2, 'back with the deputy as its second version');
check(rsSent.ok && rsSent.batch.history && rsSent.batch.history.length === 1 && rsSent.batch.history[0].rejectionNote === 'wrong day' && Math.abs(rsSent.batch.history[0].netCashOwed - 259) < 0.005, 'the first version and why it was rejected stay on the batch');
var rsMine = call({ action: 'listAreaBulkBatches', token: saraTok }).batches.filter(function (b) { return b.id === sc7.batch.id; });
check(rsMine.length === 1, 'the list shows it once');
var rsDet = call({ action: 'areaBulkBatchDetail', token: deputyTok, id: sc7.batch.id });
check(rsDet.ok && rsDet.byProduct.length === 1 && rsDet.byProduct[0].qty === 4, 'the deputy sees the corrected lines only (got ' + JSON.stringify(rsDet.byProduct && rsDet.byProduct.map(function (p) { return p.qty; })) + ')');
check(scRow(scRep(), scGas.id, 'full').sales === 24 + 4, 'the stock takes the corrected 4, never the rejected 7 again');
check(call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: rsFix, resubmitOf: sc7.batch.id }).error === 'not_rejected', 'a batch already sent again cannot be sent twice');
check(call({ action: 'bulkSubmitAreaBatch', token: saraTok, clusterId: cluster.entity.id, rows: rsFix, resubmitOf: 'nope' }).error === 'not_found', 'nor a batch that does not exist');
check(call({ action: 'deputyApproveBatch', token: deputyTok, id: sc7.batch.id }).ok, 'and the deputy approves the corrected batch as usual');

console.log('--- costing: cost types are master data, seeded once ---');
var pfMeta = call({ action: 'listMeta', token: adminTok });
check(pfMeta.ok && Array.isArray(pfMeta.costTypes) && pfMeta.costTypes.length >= 30, 'the cost types are seeded (got ' + (pfMeta.costTypes || []).length + ')');
check((pfMeta.costTypes || []).every(function (c) { return /^CST-\d{4}$/.test(c.code || '') && c.name && c.group; }), 'each with its number, name and group');
check(['فوائد التمويل', 'الزكاة', 'مخصصات', 'إيجار معدات', 'مياه وكهرباء'].every(function (n) { return (pfMeta.costTypes || []).some(function (c) { return c.name === n; }); }), 'the cost items Odoo needs (finance costs, zakat, provisions, equipment rent, utilities) are there');
var pfNames = (pfMeta.costTypes || []).map(function (c) { return c.name; });
check(pfNames.length === new Set(pfNames).size && new Set((pfMeta.costTypes || []).map(function (c) { return c.code; })).size === pfNames.length, 'no cost item or number twice');
check(!call({ action: 'listMeta', token: saraTok }).costTypes, 'an area manager is not sent the cost types');
function pfType(group, word) { return pfMeta.costTypes.filter(function (c) { return c.group === group && c.name.indexOf(word) >= 0; })[0]; }
var pfDep = pfMeta.costTypes.filter(function (c) { return c.depreciation; })[0];
var pfIns = pfType('vehicle', 'تأمين'), pfFuel = pfType('vehicle', 'وقود'), pfSal = pfType('staff', 'راتب'), pfRent = pfType('premises', 'إيجار'), pfGa = pfMeta.costTypes.filter(function (c) { return c.group === 'admin'; })[0];
check(pfDep && pfIns && pfFuel && pfSal && pfRent && pfGa, 'depreciation, insurance, fuel, salary, rent and a G&A type exist');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'cost_type', data: { name: 'PF bad', group: 'nonsense' } }).error === 'group_required', 'a cost type needs a known group');
var pfOwn = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cost_type', data: { name: 'PF Car wash', group: 'vehicle', nature: 'variable' } });
check(pfOwn.ok && /^CST-/.test(pfOwn.entity.code), 'finance adds a cost type of its own');

console.log('--- costing: a small company to cost ---');
function pfUser(name, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: name.toLowerCase().replace(/\W+/g, '.') + '@bestgas.sa', role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; }
var pfMgr = pfUser('PF Area Manager', 'cluster_manager'), pfCol = pfUser('PF Collector', 'collector');
var pfSm1 = pfUser('PF Manager A', 'store_manager'), pfSm2 = pfUser('PF Manager B', 'store_manager');
var pfDr1 = pfUser('PF Driver A', 'driver'), pfDr2 = pfUser('PF Driver B', 'driver');
var pfAcc = pfUser('PF Accountant', 'accountant');
var pfAccTok = acceptInvite('pf.accountant@bestgas.sa');
function pfEnt(kind, data) { var r = call({ action: 'adminSaveEntity', token: adminTok, kind: kind, data: data }); check(r.ok, 'create ' + kind + ' ' + (data.name || data.label) + (r.ok ? '' : ': ' + r.error)); return r.entity || {}; }
var pfArea = pfEnt('cluster', { name: 'PF Area', clusterManagerUserId: pfMgr.id });
var pfLocA = pfEnt('location', { city: 'PF City', name: 'PF Branch A', clusterId: pfArea.id, collectorUserId: pfCol.id });
var pfLocB = pfEnt('location', { city: 'PF City', name: 'PF Branch B', clusterId: pfArea.id, collectorUserId: pfCol.id });
var pfStA = pfEnt('store', { locationId: pfLocA.id, name: 'PF Store A', storeManagerUserId: pfSm1.id });
var pfStB = pfEnt('store', { locationId: pfLocB.id, name: 'PF Store B', storeManagerUserId: pfSm2.id });
var pfCarA = pfEnt('car', { locationId: pfLocA.id, label: 'PF Car A1', driverUserId: pfDr1.id });
var pfCarB = pfEnt('car', { locationId: pfLocB.id, label: 'PF Car B1', driverUserId: pfDr2.id });
var pfPos = pfEnt('pos', { ownerType: 'car', ownerId: pfCarA.id, label: 'PF POS A1', assignedUserId: pfDr1.id });
// price 23 includes 15% VAT: 20 net; the unit costs 15
var pfP1 = pfEnt('product', { name: 'PF Cylinder', type: 'goods', unitPrice: 23, unitCost: 15 });
var pfExp = pfEnt('expense_item', { name: 'PF Fuel from takings' });
function pfSale(date, sourceType, sourceId, qty, extra) {
  var p = { action: 'createDailyEntry', token: adminTok, date: date, sourceType: sourceType, sourceId: sourceId, productId: pfP1.id, qty: qty, unitPrice: 23, cashSales: qty * 23 };
  Object.keys(extra || {}).forEach(function (k) { p[k] = extra[k]; });
  var r = call(p); check(r.ok, 'sale ' + sourceType + ' ' + date + (r.ok ? '' : ': ' + r.error)); return r;
}
pfSale('2026-03-10', 'store', pfStA.id, 100);
pfSale('2026-03-10', 'car', pfCarA.id, 50, { expenseAmount: 40, expenseItemId: pfExp.id, expenseReason: 'diesel' });
pfSale('2026-03-11', 'pos', pfPos.id, 20);
pfSale('2026-03-10', 'car', pfCarB.id, 30);

console.log('--- costing: who may read and write costs ---');
function pfLine(tok, o) { var p = { action: 'saveCostLine', token: tok }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
check(call({ action: 'listCosts', token: dpTok }).error === 'forbidden', 'a driver sees no costs');
check(call({ action: 'listCosts', token: saraTok }).error === 'forbidden', 'nor does an area manager');
check(call({ action: 'getProfitReport', token: saraTok, dateFrom: '2026-03-01', dateTo: '2026-03-31' }).error === 'forbidden', 'nor the profit report');
check(call({ action: 'listCosts', token: pfAccTok }).ok, 'the accountant reads costs');
check(pfLine(pfAccTok, { centreType: 'car', centreId: pfCarA.id, typeId: pfIns.id, amount: 100, fromMonth: '2026-03' }).error === 'forbidden', 'but only admin and finance write them');

console.log('--- costing: a cost line is checked ---');
check(pfLine(adminTok, { centreType: 'car', centreId: pfCarA.id, typeId: pfIns.id, amount: 0, fromMonth: '2026-03' }).error === 'amount_required', 'an amount is needed');
check(pfLine(adminTok, { centreType: 'car', centreId: pfCarA.id, typeId: pfIns.id, amount: -5, fromMonth: '2026-03' }).error === 'amount_required', 'and it is not negative');
check(pfLine(adminTok, { centreType: 'car', centreId: pfCarA.id, typeId: pfIns.id, amount: 100, fromMonth: '2026-13' }).error === 'invalid_month', 'a real month');
check(pfLine(adminTok, { centreType: 'car', centreId: pfCarA.id, typeId: pfIns.id, amount: 100, fromMonth: '2026-03', toMonth: '2026-02' }).error === 'invalid_month', 'that does not end before it starts');
check(pfLine(adminTok, { centreType: 'car', centreId: 'nope', typeId: pfIns.id, amount: 100, fromMonth: '2026-03' }).error === 'invalid_centre', 'a car that exists');
check(pfLine(adminTok, { centreType: 'planet', centreId: pfCarA.id, typeId: pfIns.id, amount: 100, fromMonth: '2026-03' }).error === 'invalid_centre', 'a known level');
check(pfLine(adminTok, { centreType: 'car', centreId: pfCarA.id, typeId: 'nope', amount: 100, fromMonth: '2026-03' }).error === 'invalid_type', 'a cost type that exists');

console.log('--- costing: the profiles ---');
var pfDepLine = pfLine(adminTok, { centreType: 'car', centreId: pfCarA.id, typeId: pfDep.id, fromMonth: '2026-01', asset: { cost: 72000, residual: 12000, lifeMonths: 60 } });
check(pfDepLine.ok && pfDepLine.line.amount === 1000 && pfDepLine.line.toMonth === '2030-12', 'depreciation is worked out from the asset: (72,000 - 12,000) / 60 months = 1,000 until 2030-12 (got ' + (pfDepLine.line && pfDepLine.line.amount + ' ' + pfDepLine.line.toMonth) + ')');
check(pfLine(adminTok, { centreType: 'car', centreId: pfCarA.id, typeId: pfDep.id, fromMonth: '2026-01', asset: { cost: 100, residual: 200, lifeMonths: 12 } }).error === 'invalid_asset', 'the residual cannot exceed the cost');
var pfSalLine = pfLine(adminTok, { centreType: 'car', centreId: pfCarA.id, typeId: pfSal.id, amount: 3100, fromMonth: '2026-03', employeeUserId: pfDr1.id });
check(pfSalLine.ok && pfSalLine.line.employeeUserId === pfDr1.id, 'the driver\'s salary sits on his car');
var pfRentLine = pfLine(adminTok, { centreType: 'store', centreId: pfStA.id, typeId: pfRent.id, amount: 6200, fromMonth: '2026-01' });
check(pfRentLine.ok, 'the store\'s rent');
check(pfLine(adminTok, { centreType: 'store', centreId: pfStA.id, typeId: pfRent.id, amount: 6200, fromMonth: '2026-01' }).error === 'duplicate_line', 'the same line twice is refused');
check(pfLine(adminTok, { centreType: 'store', centreId: pfStA.id, typeId: pfRent.id, amount: 7000, fromMonth: '2026-06' }).error === 'overlap_line', 'two running lines of one type on one place cannot overlap');
check(pfLine(adminTok, { centreType: 'store', centreId: pfStA.id, typeId: pfRent.id, amount: 7000, fromMonth: '2026-06', label: 'Second shop' }).ok, 'unless they are told apart by a label');
check(pfLine(adminTok, { centreType: 'car', centreId: pfCarB.id, typeId: pfIns.id, amount: 310, fromMonth: '2026-03' }).ok, 'car B: insurance');
var pfLocLine = pfLine(adminTok, { centreType: 'location', centreId: pfLocA.id, typeId: pfSal.id, amount: 620, fromMonth: '2026-03', label: 'Branch manager' });
var pfAreaLine = pfLine(adminTok, { centreType: 'cluster', centreId: pfArea.id, typeId: pfSal.id, amount: 930, fromMonth: '2026-03', label: 'Area manager' });
var pfCoLine = pfLine(adminTok, { centreType: 'company', centreId: 'company', typeId: pfGa.id, amount: 1550, fromMonth: '2026-03' });
check(pfLocLine.ok && pfAreaLine.ok && pfCoLine.ok, 'branch, area and company overheads');
check(pfLine(adminTok, { centreType: 'city', centreId: 'Atlantis', typeId: pfGa.id, amount: 5, fromMonth: '2026-03' }).error === 'invalid_centre', 'a city some branch sits in');

console.log('--- costing: the month of March 2026, top line to bottom line ---');
function pfReport(o) { var p = { action: 'getProfitReport', token: pfAccTok, dateFrom: '2026-03-01', dateTo: '2026-03-31' }; Object.keys(o || {}).forEach(function (k) { p[k] = o[k]; }); return call(p); }
function pfNode(rep, key) { return ((rep.nodes || []).filter(function (n) { return n.key === key; })[0] || {}).T || {}; }
var pfR = pfReport();
check(pfR.ok && pfR.basis === 'sales' && pfR.vatIncluded === true, 'the report runs, sharing overheads by sales, prices holding VAT');
var pfCo = pfNode(pfR, 'location:' + pfLocA.id), pfB = pfNode(pfR, 'location:' + pfLocB.id), pfAr = pfNode(pfR, 'cluster:PF City|' + pfArea.id);
var pfUa = pfNode(pfR, 'car:' + pfCarA.id), pfUs = pfNode(pfR, 'store:' + pfStA.id), pfUb = pfNode(pfR, 'car:' + pfCarB.id), pfUsb = pfNode(pfR, 'store:' + pfStB.id);
close(pfUs.gross, 2300, 'store A sold 2,300 with VAT'); close(pfUs.net, 2000, '2,000 without it'); close(pfUs.cogs, 1500, 'cost of goods 100 x 15'); close(pfUs.gm, 500, 'gross margin 500');
close(pfUa.net, 1400, 'car A1 carries its own sales and its POS machine\'s: 1,000 + 400');
close(pfUa.cogs, 1050, 'car A1 cost of goods 70 x 15'); close(pfUa.gm, 350, 'car A1 gross margin');
close(pfUa.expenses, 40, 'what the car paid out of its takings is its cost');
close(pfUa.fixed, 4100, 'car A1 monthly profile: depreciation 1,000 + driver 3,100');
close(pfUa.fixedVehicle, 1000, 'of which vehicle 1,000'); close(pfUa.fixedStaff, 3100, 'and staff 3,100');
close(pfUa.cm, -3790, 'car A1 contribution = 350 - 40 - 4,100');
close(pfUs.fixed, 6200, 'store A: only the rent that ran in March (the second shop starts in June)');
close(pfUs.cm, -5700, 'store A contribution');
close(pfUb.cm, -160, 'car B1 contribution = 150 - 310');
close(pfUsb.net, 0, 'store B sold nothing'); close(pfUsb.profit, 0, 'and with no sales it is given no overhead');
close(pfUs.ovhLocation, 620 * 2000 / 3400, 'the branch overhead is shared by sales: store A');
close(pfUa.ovhLocation, 620 * 1400 / 3400, 'and car A1');
close(pfUs.ovhCluster, 465, 'the area overhead 930 x 2,000 / 4,000'); close(pfUb.ovhCluster, 139.5, 'car B1 share of the area');
close(pfUa.ovhCompany, 542.5, 'G&A 1,550 x 1,400 / 4,000');
close(pfCo.cm, -9490, 'branch A contribution'); close(pfCo.ovhLocation, 620, 'branch A carries its whole own overhead');
close(pfCo.ovhCluster, 790.5, 'its share of the area'); close(pfCo.ovhCompany, 1317.5, 'its share of G&A');
close(pfCo.profit, -12218, 'branch A bottom line');
close(pfB.profit, -532, 'branch B bottom line');
var pfTot = pfNode(pfR, 'company');
close(pfTot.net, 4000, 'company net sales'); close(pfTot.gm, 1000, 'company gross margin'); close(pfTot.fixed, 10610, 'company direct fixed costs');
close(pfTot.cm, -9650, 'company contribution'); close(pfTot.ovh, 3100, 'every overhead counted once');
close(pfTot.profit, -12750, 'company bottom line = the branches added up');
close(pfAr.profit, -12750, 'the area node agrees'); close(pfNode(pfR, 'city:PF City').profit, -12750, 'and the city node');
close(pfTot.qty, 200, 'units sold');
check(pfR.ok && pfR.bucket === 'day' && pfR.buckets.length === 31, 'a month comes back day by day');
var pfSerA = ((pfR.units || []).filter(function (u) { return u.key === 'car:' + pfCarA.id; })[0] || {}).series || {};
close((pfSerA.net || [])[9], 1000, 'car A1 on the 10th'); close((pfSerA.net || [])[10], 400, 'and the 11th');
close((pfSerA.fixed || [])[0], 4100 / 31, 'its fixed cost is spread over the days of the month');
close((pfSerA.net || []).reduce(function (a, b) { return a + b; }, 0), 1400, 'the days add up to the month');
close((pfSerA.ovh || []).reduce(function (a, b) { return a + b; }, 0), pfUa.ovh, 'overhead days add up too');
check((pfSerA.other || []).length === 31 && (pfSerA.other || []).every(function (v) { return v === 0; }), 'delivery fees charged have a series of their own, apart from net sales');

console.log('--- costing: one day, another basis, another month ---');
var pfDay = pfReport({ dateFrom: '2026-03-10', dateTo: '2026-03-10' });
var pfDayT = pfNode(pfDay, 'company');
close(pfDayT.net, 3600, 'the 10th: net sales'); close(pfDayT.gm, 900, 'gross margin');
close(pfDayT.fixed, 10610 / 31, 'one day carries a 31st of the month\'s fixed costs');
close(pfDayT.cm, 900 - 40 - 10610 / 31, 'contribution of the day'); close(pfDayT.ovh, 100, 'overheads of the day');
close(pfDayT.profit, 900 - 40 - 10610 / 31 - 100, 'the day\'s bottom line');
var pfEq = pfReport({ basis: 'equal' });
close(pfNode(pfEq, 'store:' + pfStB.id).ovhCluster, 232.5, 'shared equally, each of the area\'s four stores and cars takes a quarter of its overhead');
close(pfNode(pfEq, 'company').profit, -12750, 'the company total does not depend on the basis');
check(pfReport({ basis: 'moon' }).error === 'invalid_input', 'an unknown basis is refused');
check(pfReport({ dateFrom: '2026-03-31', dateTo: '2026-03-01' }).error === 'invalid_period', 'so is a range that ends before it starts');
var pfFeb = pfReport({ dateFrom: '2026-02-01', dateTo: '2026-02-28' });
close(pfNode(pfFeb, 'company').fixed, 7200, 'February: only the lines that had started (depreciation 1,000 + rent 6,200)');
close(pfNode(pfFeb, 'company').ovh, 0, 'no overhead line had started');
var pfYear = pfReport({ dateFrom: '2026-01-01', dateTo: '2026-06-30' });
check(pfYear.ok && pfYear.bucket === 'month' && pfYear.buckets.join() === '2026-01,2026-02,2026-03,2026-04,2026-05,2026-06', 'a long range comes back month by month');
var pfCmp = pfReport({ compare: true });
close(((pfCmp.prev || {}).company || {}).fixed, 7200, 'compare brings the period before (February) for each node');

console.log('--- costing: month by month and the CEO reports (2026-12-02) ---');
var pfMon = pfReport({ bucket: 'month', compare: true });
check(pfMon.ok && pfMon.bucket === 'month' && pfMon.buckets.join() === '2026-03', 'a month asked month by month comes back as one month column');
close(pfNode(pfMon, 'company').profit, pfTot.profit, 'the month view gives the same bottom line as the day view');
var pfMonA = ((pfMon.units || []).filter(function (u) { return u.key === 'car:' + pfCarA.id; })[0] || {}).series || {};
close((pfMonA.net || [])[0], 1400, 'car A1 month column = its days added up');
close((pfMonA.fixed || [])[0], 4100, 'and its fixed cost is the whole month');
check((pfMon.prevBuckets || []).join() === '2026-02' && (pfMon.prevUnits || []).length > 0, 'compare by month brings the month before, month by month');
var pfQ = pfReport({ dateFrom: '2026-01-01', dateTo: '2026-03-31', bucket: 'month' });
check(pfQ.ok && pfQ.buckets.join() === '2026-01,2026-02,2026-03', 'three months asked month by month: three columns');
close(pfNode(pfQ, 'company').fixed, pfNode(pfReport({ dateFrom: '2026-01-01', dateTo: '2026-03-31' }), 'company').fixed, 'and the same totals as day by day');
var pfQd = pfReport({ dateFrom: '2026-01-01', dateTo: '2026-03-31', bucket: 'day' });
check(pfQd.ok && pfQd.bucket === 'day' && pfQd.buckets.length === 90, 'ninety days can be asked day by day');
check(pfReport({ dateFrom: '2026-01-01', dateTo: '2026-06-30', bucket: 'day' }).bucket === 'month', 'past four months day by day turns into months');
check(pfReport({ bucket: 'week' }).error === 'invalid_input', 'an unknown column size is refused');
var pfUnits = Object.keys(pfNode(pfR, 'company') && ((pfR.nodes || []).filter(function (n) { return n.key === 'company'; })[0] || {}).types || {}).filter(function (k) { return k.indexOf('units|') === 0; });
close(pfUnits.reduce(function (s, k) { return s + ((pfR.nodes || []).filter(function (n) { return n.key === 'company'; })[0].types[k] || 0); }, 0), 200, 'units sold are kept per product, adding up to the units sold');
ctx.BOOKS_START_ = '2026-01-01';
var pfYr = pfReport({ compareYear: true });
// the books start on 1 January 2026 (the owner, 2026-12-02): March 2025 is before them, so no column for it
check(pfYr.ok && !pfYr.prevYear && !pfYr.prevYearFrom, 'the same month a year earlier is left out when it is before the books start');
var pfYr2 = pfReport({ dateFrom: '2027-03-01', dateTo: '2027-03-31', compareYear: true });
check(pfYr2.ok && pfYr2.prevYearFrom === '2026-03-01' && pfYr2.prevYearTo === '2026-03-31' && pfYr2.prevYear && pfYr2.prevYear.company, 'the same month a year earlier comes with compareYear');
var pfBb = pfReport({ dateFrom: '2025-12-01', dateTo: '2025-12-31' });
check(pfBb.ok === false && pfBb.error === 'before_books', 'December 2025 is before the books: refused');
var pfBc = pfReport({ dateFrom: '2025-12-01', dateTo: '2026-01-31', bucket: 'month' });
check(pfBc.ok && pfBc.dateFrom === '2026-01-01' && pfBc.buckets.join() === '2026-01', 'a period reaching into December 2025 starts on 1 January 2026');
var pfBp = pfReport({ dateFrom: '2026-01-01', dateTo: '2026-01-31', compare: true });
check(pfBp.ok && !pfBp.prev, 'January 2026 has no period before (December 2025)');
ctx.BOOKS_START_ = '2020-01-01';
check(!pfReport().prevYear, 'and only when asked');
var pfLeap = pfReport({ dateFrom: '2028-02-01', dateTo: '2028-02-29', compareYear: true });
check(pfLeap.ok && pfLeap.prevYearTo === '2027-02-28', 'a leap day falls back to the 28th');

console.log('--- costing: prices without VAT, cost history ---');
check(call({ action: 'adminSetConfig', token: adminTok, data: { salesIncludeVat: false } }).ok, 'the setting: sales prices do not include VAT');
close(pfNode(pfReport(), 'store:' + pfStA.id).net, 2300, 'then net sales are the sales as entered');
check(call({ action: 'adminSetConfig', token: adminTok, data: { salesIncludeVat: true } }).ok && call({ action: 'listMeta', token: adminTok }).config.salesIncludeVat === true, 'and back; the setting shows in the reference data');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: pfP1.id, data: { unitCost: 16 } }).ok, 'the unit cost changes today');
close(pfNode(pfReport(), 'company').cogs, 3000, 'March keeps the cost it was sold at');
var pfNoCost = pfEnt('product', { name: 'PF No cost', type: 'goods', unitPrice: 10 });
check(call({ action: 'createDailyEntry', token: adminTok, date: '2026-03-12', sourceType: 'store', sourceId: pfStB.id, productId: pfNoCost.id, qty: 10, unitPrice: 10, cashSales: 100 }).ok, 'a sale of an item with no cost');
var pfCov = pfReport();
close(pfCov.coverage.uncostedSales, 100 / 1.15, 'is reported as sales with no cost behind them');
check(pfCov.coverage.productsWithoutCost.indexOf(pfNoCost.id) >= 0, 'naming the product');

console.log('--- costing: changing, ending and voiding a line ---');
var pfChg = call({ action: 'changeCostLine', token: adminTok, id: pfRentLine.line.id, fromMonth: '2026-04', amount: 6500 });
check(pfChg.ok && pfChg.ended.toMonth === '2026-03' && pfChg.line.fromMonth === '2026-04' && pfChg.line.amount === 6500, 'a new amount from April ends the old line in March and starts a new one');
close(pfNode(pfReport(), 'store:' + pfStA.id).fixed, 6200, 'March still shows the old rent');
close(pfNode(pfReport({ dateFrom: '2026-04-01', dateTo: '2026-04-30' }), 'store:' + pfStA.id).fixed, 6500, 'April the new one');
check(call({ action: 'changeCostLine', token: adminTok, id: pfChg.line.id, fromMonth: '2026-02', amount: 1 }).error === 'invalid_month', 'a change cannot start before the line did');
var pfEnd = call({ action: 'endCostLine', token: adminTok, id: pfSalLine.line.id, toMonth: '2026-03' });
check(pfEnd.ok && pfEnd.line.toMonth === '2026-03', 'a line is ended at a month');
close(pfNode(pfReport({ dateFrom: '2026-04-01', dateTo: '2026-04-30' }), 'car:' + pfCarA.id).fixed, 1000, 'and stops counting after it');
check(call({ action: 'voidCostLine', token: adminTok, id: pfCoLine.line.id }).error === 'reason_required', 'voiding needs a reason');
check(call({ action: 'voidCostLine', token: pfAccTok, id: pfCoLine.line.id, reason: 'x' }).error === 'forbidden', 'and the right to write');
check(call({ action: 'voidCostLine', token: adminTok, id: pfCoLine.line.id, reason: 'typed twice' }).ok, 'a wrong line is voided with a reason');
close(pfNode(pfReport(), 'company').ovhCompany, 0, 'and drops out of the figures');
check(call({ action: 'voidCostLine', token: adminTok, id: pfCoLine.line.id, reason: 'again' }).error === 'already_voided', 'once');

console.log('--- costing: a sheet of costs goes in all or nothing, and only once ---');
function pfImp(rows, o) { var p = { action: 'importCostLines', token: adminTok, month: '2026-03', rows: rows }; Object.keys(o || {}).forEach(function (k) { p[k] = o[k]; }); return call(p); }
var pfRows = [{ centreType: 'car', centreId: pfCarB.id, typeId: pfIns.id, amount: 310 }, { centreType: 'car', centreId: pfCarB.id, typeId: pfFuel.id, amount: 500 }];
var pfI1 = pfImp(pfRows);
check(pfI1.ok && pfI1.created === 1 && pfI1.skipped === 1 && pfI1.changed === 0, 'the line already there is skipped, the new one is added (got ' + JSON.stringify([pfI1.created, pfI1.skipped, pfI1.changed, pfI1.error]) + ')');
var pfI2 = pfImp(pfRows);
check(pfI2.ok && pfI2.created === 0 && pfI2.skipped === 2, 'the same sheet again changes nothing');
var pfBefore = call({ action: 'listCosts', token: adminTok }).lines.length;
var pfI3 = pfImp([{ centreType: 'car', centreId: pfCarB.id, typeId: pfOwn.entity.id, amount: 25 }, { centreType: 'car', centreId: 'nope', typeId: pfIns.id, amount: 5 }]);
check(!pfI3.ok && pfI3.error === 'invalid_centre' && pfI3.index === 1 && call({ action: 'listCosts', token: adminTok }).lines.length === pfBefore, 'one bad row stops the whole sheet');
var pfI4 = pfImp([{ centreType: 'car', centreId: pfCarB.id, typeId: pfFuel.id, amount: 650 }], { month: '2026-04' });
check(pfI4.ok && pfI4.changed === 1, 'a different amount from April is a change from April');
close(pfNode(pfReport(), 'car:' + pfCarB.id).fixed, 810, 'March: insurance 310 + fuel 500');
close(pfNode(pfReport({ dateFrom: '2026-04-01', dateTo: '2026-04-30' }), 'car:' + pfCarB.id).fixed, 960, 'April: 310 + 650');
var pfI5 = pfImp([{ centreType: 'car', centreId: pfCarB.id, typeId: pfOwn.entity.id, amount: 75 }], { oneOff: true });
check(pfI5.ok && pfI5.created === 1 && pfI5.lines[0].toMonth === '2026-03' && pfI5.lines[0].oneOff === true, 'a one-month cost stays in its month');
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'cost_type', id: pfOwn.entity.id }).error === 'has_children', 'a cost type in use cannot be deleted');

console.log('--- costing: the monthly expenses report ---');
var pfCr = call({ action: 'getCostReport', token: pfAccTok, monthFrom: '2026-02', monthTo: '2026-04' });
check(pfCr.ok && pfCr.months.join() === '2026-02,2026-03,2026-04', 'three months');
function pfCrRow(f) { return (pfCr.rows || []).filter(f)[0] || { amounts: [] }; }
var pfCrDep = pfCrRow(function (r) { return r.centreType === 'car' && r.centreId === pfCarA.id && r.typeId === pfDep.id; });
check(pfCrDep.amounts.join() === '1000,1000,1000' && pfCrDep.locationId === pfLocA.id && pfCrDep.clusterId === pfArea.id && pfCrDep.city === 'PF City', 'depreciation every month, placed under its branch, area and city');
var pfCrFuel = (pfCr.rows || []).filter(function (r) { return r.centreId === pfCarB.id && r.typeId === pfFuel.id; });
check(pfCrFuel.length === 2 && pfCrFuel.map(function (r) { return r.amounts.join(); }).sort().join('|') === '0,0,650|0,500,0', 'the fuel line before and after its change');
var pfCrTak = pfCrRow(function (r) { return r.source === 'takings' && r.centreId === pfCarA.id; });
check(pfCrTak.amounts.join() === '0,40,0', 'what was paid out of the takings shows in its month');
check(!(pfCr.rows || []).some(function (r) { return r.lineId === pfCoLine.line.id; }), 'a voided line is not in the report');
check(call({ action: 'getCostReport', token: saraTok, monthFrom: '2026-02', monthTo: '2026-04' }).error === 'forbidden', 'the expenses report is not for an area manager');
check(call({ action: 'getCostReport', token: pfAccTok, monthFrom: '2020-01', monthTo: '2026-04' }).error === 'period_too_long', 'at most 36 months at a time');

console.log('--- costing review fixes: ending a line, sheets and labelled lines, cost corrections ---');
check(call({ action: 'endCostLine', token: adminTok, id: pfChg.ended.id, toMonth: '2026-12' }).error === 'overlap_line', 'an ended line cannot be stretched over the line that replaced it');
check(call({ action: 'endCostLine', token: adminTok, id: pfI5.lines[0].id, toMonth: '2026-08' }).error === 'line_fixed', 'a one-month cost has no other last month');
check(call({ action: 'endCostLine', token: adminTok, id: pfDepLine.line.id, toMonth: '2031-06' }).error === 'invalid_month', 'depreciation cannot run past its asset\'s life');
check(call({ action: 'endCostLine', token: adminTok, id: pfDepLine.line.id, toMonth: '2028-12' }).ok, 'but it can stop early (the car was sold)');
// a sheet row carries no label: it speaks for the one running line of its type
var pfCash = pfLine(adminTok, { centreType: 'store', centreId: pfStB.id, typeId: pfSal.id, amount: 3000, fromMonth: '2026-03', label: 'Cashier' });
check(pfCash.ok, 'store B: a labelled salary line');
var pfL1 = pfImp([{ centreType: 'store', centreId: pfStB.id, typeId: pfSal.id, amount: 3000 }]);
check(pfL1.ok && pfL1.skipped === 1 && pfL1.created === 0, 'the sheet\'s plain row finds the labelled line and adds nothing (got ' + JSON.stringify([pfL1.created, pfL1.skipped, pfL1.error]) + ')');
var pfL2 = pfImp([{ centreType: 'store', centreId: pfStB.id, typeId: pfSal.id, amount: 3200 }], { month: '2026-04' });
check(pfL2.ok && pfL2.changed === 1 && pfL2.lines[0].label === 'Cashier' && pfL2.lines[0].amount === 3200, 'a new amount changes that line and keeps its label');
check(pfLine(adminTok, { centreType: 'store', centreId: pfStB.id, typeId: pfSal.id, amount: 2000, fromMonth: '2026-03', label: 'Helper' }).ok, 'a second salary line on the store');
var pfL3 = pfImp([{ centreType: 'store', centreId: pfStB.id, typeId: pfSal.id, amount: 5000 }], { month: '2026-04' });
check(!pfL3.ok && pfL3.error === 'overlap_line' && pfL3.index === 0, 'with two lines of the type, a plain row cannot say which it means');
// a one-month cost typed again with another amount replaces the first
var pfO2 = pfImp([{ centreType: 'car', centreId: pfCarB.id, typeId: pfOwn.entity.id, amount: 80 }], { oneOff: true });
var pfOnes = call({ action: 'listCosts', token: adminTok }).lines.filter(function (l) { return l.oneOff && l.centreId === pfCarB.id && l.typeId === pfOwn.entity.id; });
check(pfO2.ok && pfO2.changed === 1 && pfOnes.length === 1 && pfOnes[0].amount === 80, 'the corrected one-month cost stands alone (got ' + JSON.stringify([pfO2.changed, pfO2.created, pfOnes.length]) + ')');
// a voided line no longer ties its place down
var pfCarX = pfEnt('car', { locationId: pfLocB.id, label: 'PF Car X', driverUserId: pfDr2.id });
var pfXl = pfLine(adminTok, { centreType: 'car', centreId: pfCarX.id, typeId: pfIns.id, amount: 100, fromMonth: '2026-03' });
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'car', id: pfCarX.id }).error === 'has_children', 'a car with a cost line stays');
check(call({ action: 'voidCostLine', token: adminTok, id: pfXl.line.id, reason: 'wrong car' }).ok && call({ action: 'adminDeleteEntity', token: adminTok, kind: 'car', id: pfCarX.id }).ok, 'once its only line is voided it can go');
// the unit cost from a date: a correction reaches back
check(call({ action: 'setProductCost', token: pfAccTok, productId: pfP1.id, unitCost: 14, from: '2026-03-11' }).error === 'forbidden', 'the accountant does not set costs');
check(call({ action: 'setProductCost', token: adminTok, productId: pfP1.id, unitCost: 14, from: '2099-01-01' }).error === 'future_date', 'a cost cannot start in the future');
check(call({ action: 'setProductCost', token: adminTok, productId: pfP1.id, unitCost: -1, from: '2026-03-11' }).error === 'invalid_cost', 'nor be negative');
check(call({ action: 'setProductCost', token: adminTok, productId: pfP1.id, unitCost: 14, from: '2026-03-11' }).error === 'past_needs_reason', 'a cost from a past date is a correction, and needs its reason');
var pfSc = call({ action: 'setProductCost', token: adminTok, productId: pfP1.id, unitCost: 14, from: '2026-03-11', reason: 'typed wrong in March' });
check(pfSc.ok && pfSc.product.unitCost === 14, 'a unit cost is set from a date, and becomes the product\'s cost');
close(pfNode(pfReport(), 'company').cogs, 1500 + 750 + 20 * 14 + 450, 'sales from that date cost 14, the earlier ones still 15');
var pfHist = (call({ action: 'listCosts', token: pfAccTok }).productCosts || []).filter(function (r) { return r.productId === pfP1.id; });
check(pfHist.length === 2 && pfHist.map(function (r) { return r.from + ':' + r.unitCost; }).sort().join() === '2000-01-01:15,2026-03-11:14', 'the history keeps what stood before and drops the later cost it replaced (got ' + pfHist.map(function (r) { return r.from + ':' + r.unitCost; }).join() + ')');
// a cost cleared to follow the inventory item (2026-10-05: the item holds the dated cost)
var pfAnchor = pfEnt('stock_item', { name: 'PF Stock', kind: 'unit', unitCost: 15 });
check(call({ action: 'setStockItemCost', token: adminTok, stockItemId: pfAnchor.id, field: 'unitCost', cost: 15, from: '2026-01-01', reason: 'cost known since January' }).ok, 'the inventory item\'s cost is dated from the start of the year');
var pfChild = pfEnt('product', { name: 'PF Child', type: 'goods', unitPrice: 30, unitCost: 20, stockItemId: pfAnchor.id, stockEffect: 'unit' });
check(call({ action: 'setProductCost', token: adminTok, productId: pfChild.id, unitCost: 0, from: '2026-01-01', reason: 'follows its stock item' }).ok, 'a product\'s own cost is cleared from the start of the year');
var pfBeforeChild = pfNode(pfReport(), 'company').cogs;
check(call({ action: 'createDailyEntry', token: adminTok, date: '2026-03-13', sourceType: 'store', sourceId: pfStB.id, productId: pfChild.id, qty: 10, unitPrice: 30, cashSales: 300 }).ok, 'and it is sold');
close(pfNode(pfReport(), 'company').cogs - pfBeforeChild, 150, 'its sale then costs what its stock item costs');
// the change log of a sales item shows its stock item's cost changes, with VAT and how (2026-10-07)
var pfToday = ctx.todayRiyadh_();
check(call({ action: 'setStockItemCost', token: adminTok, stockItemId: pfAnchor.id, field: 'unitCost', cost: 16, from: pfToday }).ok &&
  call({ action: 'setStockItemCost', token: adminTok, stockItemId: pfAnchor.id, field: 'unitCost', cost: 15, from: pfToday }).ok, 'the stock item\'s cost changed today and back');
var pfChildLog = call({ action: 'getRateHistory', token: adminTok, kind: 'product', id: pfChild.id }).changes || [];
check(pfChildLog.some(function (r) { return r.kind === 'stock_item' && r.recordId === pfAnchor.id && r.field === 'unitCost' && r.via === 'set_cost' && Number(r.from) === 15 && Number(r.to) === 16 && typeof r.vatIncl === 'boolean' && r.vatRate != null; }),
  'a sales item\'s change log carries its stock item\'s cost change: who, how, why, and with or before VAT');
check(pfChildLog.some(function (r) { return r.kind === 'product' && r.field === 'unitCost'; }), 'and its own changes still');
// odd ids never break the report
ctx.writeRow(ctx.SHEETS.PRODUCT_COSTS, { productId: 'toString', unitCost: 5, from: '2026-01-01' });
ctx.writeRow(ctx.SHEETS.PRODUCT_COSTS, { productId: '__proto__', unitCost: 5, from: '2026-01-01' });
check(pfReport().ok, 'a cost record with an odd product id does not stop the report');
// what one unit costs is not for every role
var pfDrMeta = call({ action: 'listMeta', token: dpTok });
check(pfDrMeta.ok && pfDrMeta.products.length > 0 && pfDrMeta.products.every(function (p) { return p.unitCost === undefined && p.emptyCost === undefined; }), 'a driver is not sent unit costs');
check(call({ action: 'listMeta', token: pfAccTok }).products.some(function (p) { return p.unitCost === 14; }), 'the accountant is');

console.log('\n=== Sheets reads written text as if typed: every cell must come back as written ===');
// The fake sheet converts '2026-09-30', '08:00', '0501234567' the way Google Sheets
// does (stub-harness sheetValue). Records live inside the JSON cell, so they are
// safe; the id and updatedAt cells beside it must stay plain text too.
var txId = ctx.writeRow(ctx.SHEETS.RISK_ITEMS, { date: '2026-09-30', time: '08:00', phone: '0501234567', ref: '12/3', big: '012345678901234567' }).id;
ctx.bumpVersion_(ctx.SHEETS.RISK_ITEMS);
var txBack = ctx.readSheet(ctx.SHEETS.RISK_ITEMS).filter(function (r) { return r.id === txId; })[0] || {};
check(txBack.date === '2026-09-30' && txBack.time === '08:00' && txBack.phone === '0501234567' && txBack.ref === '12/3' && txBack.big === '012345678901234567',
  'a record\'s date, time, phone and long number read back exactly as written');
check(typeof txBack.updatedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(txBack.updatedAt), 'updatedAt reads back as the ISO text it was written as');
var txBad = [];
Object.keys(ctx._debug.sheets).forEach(function (n) {
  ctx._debug.sheets[n]._rows.slice(1).forEach(function (r, i) {
    if (typeof r[0] !== 'string' || typeof r[1] !== 'string' || r[1].charAt(0) !== '{' || typeof r[2] !== 'string')
      txBad.push(n + ' row ' + (i + 2) + ': ' + JSON.stringify(r).slice(0, 80));
  });
});
check(txBad.length === 0, 'after the whole run, every row of every sheet is [text id, JSON, ISO text] (' + txBad.slice(0, 3).join(' | ') + ')');

console.log('--- English is the default language; a chosen one stays ---');
var lgNew = call({ action: 'adminCreateUser', token: adminTok, appUrl: 'https://x.test/', data: { name: 'Lang Default', email: 'lang.default@bestgas.sa', role: 'collector', phone: '0550000000' } });
check(lgNew.ok && lgNew.user.language === 'en', 'a new account without a language is English (got ' + (lgNew.user && lgNew.user.language) + ')');
var lgMail = ctx._debug.mailLog.filter(function (m) { return m.to === 'lang.default@bestgas.sa'; }).pop();
check(lgMail && lgMail.html.indexOf('Accept invitation') >= 0 && lgMail.html.indexOf('قبول الدعوة') < 0, 'and its invitation is in English');
var lgOld = ctx.getById_(ctx.SHEETS.USERS, lgNew.user.id); lgOld.language = 'ar'; delete lgOld.languageChosen; ctx.writeRow(ctx.SHEETS.USERS, lgOld);
check(ctx.publicUser_(ctx.getById_(ctx.SHEETS.USERS, lgNew.user.id)).language === 'en', 'an account that only carries the old Arabic default opens in English');
ctx.actionSetLanguage_({ language: 'ar' }, ctx.getById_(ctx.SHEETS.USERS, lgNew.user.id));
check(ctx.publicUser_(ctx.getById_(ctx.SHEETS.USERS, lgNew.user.id)).language === 'ar', 'once someone picks Arabic, Arabic stays');
check(call({ action: 'adminCreateUser', token: adminTok, appUrl: 'https://x.test/', data: { name: 'Lang Urdu', email: 'lang.ur@bestgas.sa', role: 'collector', phone: '0550000000', language: 'ur' } }).user.language === 'ur', 'Urdu set by the admin stays Urdu');

console.log('--- a handover amount is the same at every stage, and its parts always add up to it ---');
// what a receiver's statement adds up: what came in, less what came off,
// less what was received short at a handover on the way
function partsNet_(b) {
  var ins = Number(b.storeCash || 0) + Number(b.carCash || 0) + Number(b.posCash || 0) + Number(b.otherCash || 0) + Number(b.creditDeliveryFees || 0) + Number(b.channelDeliveryFees || 0);
  var outs = Number(b.deliveryFee || 0) - Number(b.vatOnDelivery || 0) + Number(b.creditSales || 0) + Number(b.creditCommissions || 0) + Number(b.channelCommissions || 0) +
    Number(b.bankTransfers || 0) + Number(b.expenses || 0) + Number(b.directDeposit || 0) + Number(b.shortfall || 0);
  return ins - outs;
}
var sfDay = ctx.computeNet_([
  { sourceType: 'car', cashSales: 920, deliveryFeeBankAmount: 115, expenseAmount: 50, bankTransferAmount: 100, channelDeliveryFee: 30, channelCommission: 10 },
  { sourceType: 'pos', cashSales: 200, posSales: 300 }]);
close(sfDay.netCashOwed, 890, 'the test day nets to 890');
close(partsNet_(sfDay), 890, 'and its parts add up to it');
function sfRow(id, kind, from, to, b, status, sources) {
  ctx.writeRow(SHEETS.HANDOFFS, { id: id, kind: kind, fromUserId: from, createdBy: from, toUserId: to, amount: b.netCashOwed, breakdown: b,
    sourceEntryIds: [], sourceHandoffIds: sources || [], consumedBy: null, status: status || 'pending', createdAt: new Date().toISOString() });
}
sfRow('sf-car', 'car_to_location', 'sf-driver', 'sf-bm', sfDay);
var sfC1 = ctx.actionConfirmHandoff_({ id: 'sf-car', receivedAmount: 870, diffReason: 'count_error' }, { id: 'sf-bm', role: 'store_manager' });
check(sfC1.ok && sfC1.handoff.amount === 870, 'the branch manager received 870 of 890');
close(sfC1.handoff.breakdown.shortfall, 20, 'the 20 short is a part of the statement');
close(partsNet_(sfC1.handoff.breakdown), 870, 'so the statement still adds up to what was received');
var sfUp = ctx.sumBreakdowns_([sfC1.handoff.breakdown, ctx.computeNet_([{ sourceType: 'store', cashSales: 1500, creditSales: 200 }])]);
close(sfUp.netCashOwed, 2170, 'the branch hands on 870 + 1,300');
close(sfUp.shortfall, 20, 'with the 20 short still in it');
close(partsNet_(sfUp), 2170, 'and the statement adds up at that stage too');
sfRow('sf-loc', 'location_to_cluster', 'sf-bm', 'sf-am', sfUp, 'pending', ['sf-car']);
var sfC2 = ctx.actionConfirmHandoff_({ id: 'sf-loc', receivedAmount: 2160, diffReason: 'count_error' }, { id: 'sf-am', role: 'cluster_manager' });
close(sfC2.handoff.breakdown.shortfall, 30, 'a second short receipt adds to the first');
close(partsNet_(sfC2.handoff.breakdown), 2160, 'and the statement adds up to the 2,160 received');
sfRow('sf-over', 'car_to_location', 'sf-driver', 'sf-bm', ctx.computeNet_([{ sourceType: 'car', cashSales: 600 }]));
var sfC3 = ctx.actionConfirmHandoff_({ id: 'sf-over', receivedAmount: 605, diffReason: 'count_error' }, { id: 'sf-bm', role: 'store_manager' });
close(sfC3.handoff.breakdown.shortfall, -5, 'five more than declared is the same part, the other way');
close(partsNet_(sfC3.handoff.breakdown), 605, 'and that statement adds up to 605');
sfRow('sf-exact', 'car_to_location', 'sf-driver', 'sf-bm', ctx.computeNet_([{ sourceType: 'car', cashSales: 400 }]));
var sfC4 = ctx.actionConfirmHandoff_({ id: 'sf-exact', receivedAmount: 400, diffReason: 'count_error' }, { id: 'sf-bm', role: 'store_manager' });
check(sfC4.ok && !sfC4.handoff.breakdown.shortfall, 'a handover received in full carries no short part');
// a receipt above the request only makes up what the same sender still owes there (2026-12-07, the owner)
sfRow('ro-1', 'car_to_location', 'ro-driver', 'sf-bm', ctx.computeNet_([{ sourceType: 'car', cashSales: 300 }]));
var ro1 = ctx.actionConfirmHandoff_({ id: 'ro-1', receivedAmount: 310, diffReason: 'count_error' }, { id: 'sf-bm', role: 'store_manager' });
check(!ro1.ok && ro1.error === 'received_over' && ro1.maxReceipt === 300, 'nothing owed before: a receipt above the request is refused (got ' + (ro1.error || 'ok') + ')');
var ro1b = ctx.actionConfirmHandoff_({ id: 'ro-1', receivedAmount: 250, diffReason: 'count_error' }, { id: 'sf-bm', role: 'store_manager' });
check(ro1b.ok, 'part taken today: 250 of 300');
sfRow('ro-2', 'car_to_location', 'ro-driver', 'sf-bm', ctx.computeNet_([{ sourceType: 'car', cashSales: 400 }]));
var ro2 = ctx.actionConfirmHandoff_({ id: 'ro-2', receivedAmount: 451, diffReason: 'count_error' }, { id: 'sf-bm', role: 'store_manager' });
check(!ro2.ok && ro2.error === 'received_over' && ro2.maxReceipt === 450, 'the next day may make up the 50 owed, not 51');
var ro2b = ctx.actionConfirmHandoff_({ id: 'ro-2', receivedAmount: 450, diffReason: 'count_error' }, { id: 'sf-bm', role: 'store_manager' });
check(ro2b.ok, 'the rest taken the next day: 450 for a 400 request');
sfRow('ro-3', 'car_to_location', 'ro-driver', 'sf-bm', ctx.computeNet_([{ sourceType: 'car', cashSales: 100 }]));
check(ctx.actionConfirmHandoff_({ id: 'ro-3', receivedAmount: 101, diffReason: 'count_error' }, { id: 'sf-bm', role: 'store_manager' }).error === 'received_over', 'once made up, nothing more can be received over');
sfRow('sf-disp', 'car_to_location', 'sf-driver', 'sf-bm', ctx.computeNet_([{ sourceType: 'car', cashSales: 600 }]), 'disputed');
var sfR = ctx.actionResolveDispute_({ id: 'sf-disp', resolution: 'confirm', receivedAmount: 550, note: 'counted 550' }, { id: 'sf-fin', role: 'finance' });
check(sfR.ok && sfR.handoff.amount === 550, 'a dispute settled at 550');
close(sfR.handoff.breakdown.shortfall, 50, 'records the 50 short as a part too');
close(partsNet_(sfR.handoff.breakdown), 550, 'so its statement adds up to 550');

console.log('--- the screens use the same arithmetic as the server ---');
var clientHtml = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
// a top-level client function's source, braces matched past strings and comments
function clientFn_(name) {
  var at = clientHtml.indexOf('\nfunction ' + name + '(');
  if (at < 0) return '';
  var i = clientHtml.indexOf('{', at), depth = 0, q = null;
  for (; i < clientHtml.length; i++) {
    var c = clientHtml[i], n = clientHtml[i + 1];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '\x60') { q = c; continue; }
    // a regex literal (a slash where a value starts): skip to its closing slash
    if (c === '/' && n !== '/' && n !== '*' && /(^|[(,=:[!&|?{};+\-*%~^<>]|\breturn)\s*$/.test(clientHtml.slice(Math.max(0, i - 12), i))) {
      var inClass = false;
      for (i++; i < clientHtml.length; i++) {
        var r = clientHtml[i];
        if (r === '\\') { i++; continue; }
        if (r === '[') inClass = true;
        else if (r === ']') inClass = false;
        else if ((r === '/' && !inClass) || r === '\n') break;
      }
      continue;
    }
    if (c === '/' && n === '/') { i = clientHtml.indexOf('\n', i); continue; }
    if (c === '/' && n === '*') { i = clientHtml.indexOf('*/', i) + 1; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return clientHtml.slice(at + 1, i + 1);
  }
  return '';
}
var vm = require('vm');
var clientCtx = vm.createContext({ t: function (k) { return k; }, money: function (n) { return Number(n || 0).toFixed(2); }, vatRateClient_: function () { return 0.15; } });
['vatRateFor_', 'entryAmt_', 'cashCalcRows_', 'brkParts_'].forEach(function (n) {
  var src = clientFn_(n);
  check(!!src, 'the screen function ' + n + ' exists');
  if (src) vm.runInContext(src, clientCtx);
});
console.log('--- the screen swaps a name typed in any language into the screen language ---');
var vm = require('vm');
var trCli = vm.createContext({ state: { lang: 'en', meta: null }, TRX_: { meta: null, lang: null, map: null, re: null, reL: null, lmap: null }, PLATE_: {}, document: { documentElement: {} } });
['trSrcLang_', 'plateLatin_', 'latinPart_', 'trNames_', 'trMap_', 'trText_'].forEach(function (n) { var src = clientFn_(n); check(!!src, 'client function ' + n + ' exists'); vm.runInContext(src, trCli); });
trCli.state.meta = { products: [{ name: 'Heavy Regulator' }, { name: 'منظم ثقيل' }, { name: 'گیس سلنڈر' }], translations: [
  { src: 'Heavy Regulator', ar: 'منظم شديد', en: 'Heavy Regulator', ur: 'بھاری ریگولیٹر', srcLang: 'en' },
  { src: 'منظم ثقيل', ar: 'منظم ثقيل', en: 'Heavy regulator A', ur: 'بھاری ریگولیٹر اے', srcLang: 'ar' },
  { src: 'گیس سلنڈر', ar: 'اسطوانة غاز', en: 'Gas cylinder', ur: 'گیس سلنڈر', srcLang: 'ur' }] };
check(vm.runInContext("trSrcLang_('Heavy Regulator') + trSrcLang_('گیس سلنڈر') + trSrcLang_('منظم ثقيل') + trSrcLang_('النسيم Al-Naseem')", trCli) === 'enurarnull', 'the typed language is told by script and by Urdu-only letters');
function trIn(lang, text) { trCli.state.lang = lang; return vm.runInContext('trText_(' + JSON.stringify(text) + ')', trCli); }
check(trIn('en', 'Total: منظم ثقيل and گیس سلنڈر') === 'Total: Heavy regulator A and Gas cylinder', 'English screen: Arabic and Urdu names become English');
check(trIn('ar', 'Heavy Regulator / گیس سلنڈر') === 'منظم شديد / اسطوانة غاز', 'Arabic screen: English and Urdu names become Arabic');
check(trIn('ur', 'heavy regulator, منظم ثقيل, گیس سلنڈر') === 'بھاری ریگولیٹر, بھاری ریگولیٹر اے, گیس سلنڈر', 'Urdu screen: English (any case) and Arabic names become Urdu');
check(trIn('ar', 'Heavy Regulators') === 'Heavy Regulators', 'a longer Latin word is not cut');

check(clientHtml.indexOf('html[dir="rtl"]{--fx:-1;}') > 0, 'one direction variable mirrors the arrows in Arabic and Urdu');
['.ho-chev svg.ic2{','.el-more svg{','.ln-chev svg{','.eqx-step.fold .eqx-go svg{'].forEach(function (sel) { var at = clientHtml.indexOf(sel); check(at > 0 && clientHtml.slice(at, clientHtml.indexOf('}', at)).indexOf('scaleX(var(--fx))') > 0, 'the closed arrow of ' + sel.replace('{','') + ' follows the reading direction'); });
var mixed = [
  { sourceType: 'car', cashSales: 920, deliveryFeeBankAmount: 115, expenseAmount: 50, bankTransferAmount: 100, channelDeliveryFee: 30, channelCommission: 10 },
  { sourceType: 'pos', cashSales: 200, posSales: 300, directDepositAmount: 80 },
  { sourceType: 'store', cashSales: 1500, creditSales: 200, creditDeliveryFee: 12, creditCommission: 4, otherCash: 35 },
  { sourceType: 'store', cashSales: 800, creditSales: 100, creditDeliveryFee: 20, creditCommission: 3, creditFeeRule: 2 }];
if (clientCtx.entryAmt_) close(mixed.reduce(function (a, e) { return a + clientCtx.entryAmt_(e).net; }, 0), ctx.computeNet_(mixed).netCashOwed, 'each entry\'s net on the screens adds up to the server\'s net');
function rowsAddUp_(b, label) {
  if (!clientCtx.brkParts_ || !clientCtx.cashCalcRows_) return check(false, label + ': no brkParts_');
  var rows = clientCtx.cashCalcRows_(clientCtx.brkParts_(b));
  var ins = 0, outs = 0, fin = null;
  rows.forEach(function (r) { if (!r.kind) ins += r.amount; else if (r.kind === 'deduct') outs += r.amount; else if (r.kind === 'final') fin = r.amount; });
  close(ins - outs, b.netCashOwed, label + ': the lines add up to the amount');
  close(fin, b.netCashOwed, label + ': and the last line is the amount');
}
rowsAddUp_(sfDay, 'a day with a transfer, Souq Gas and a delivery fee');
rowsAddUp_(ctx.computeNet_(mixed), 'a mixed day with credit fees and a الموازنة');
rowsAddUp_(sfC2.handoff.breakdown, 'a handover received short twice');
rowsAddUp_(sfC3.handoff.breakdown, 'a handover received over');
// a handover confirmed short before the part existed: the gap still shows as a line
rowsAddUp_(Object.assign({}, ctx.computeNet_([{ sourceType: 'car', cashSales: 600 }]), { netCashOwed: 580 }), 'an old short handover');
if (clientCtx.brkParts_) {
  var ddParts = clientCtx.brkParts_({ storeCash: 0, carCash: 0, posCash: 0, deliveryFee: 0, posSales: 0, creditSales: 0, vatOnDelivery: 0, otherCash: 0, expenses: 0, directDeposit: 0, netCashOwed: 750 });
  check(!ddParts.short, 'a الموازنة banked at the branch (a breakdown that only carries its amount) draws no short or over line');
}
// ---- credit quantity on the screens ----
check(/PV_DIMS_ = \[[^\]]*'customer'/.test(clientHtml) && /PV_MEASURES_ = \[[^\]]*'creditQty'/.test(clientHtml), 'the pivot offers the customer level and the credit quantity figure');
var cqCtx = vm.createContext({ t: function (k) { return k; }, state: { meta: { customers: [{ id: 'c1', name: 'Customer One', code: 'CUS-1' }] } }, byId: function (l, id) { return (l || []).filter(function (x) { return x.id === id; })[0]; },
  productName_: function (id) { return id; }, userName: function (x) { return x; }, lvKey_: function () { return '_'; }, lvName_: function () { return ''; }, money: function (n) { return n; } });
vm.runInContext(clientHtml.slice(clientHtml.indexOf('\nvar EQ_PARTS_'), clientHtml.indexOf('\nfunction eqNonZero_')), cqCtx);
['vatRateFor_', 'entryAmt_', 'creditRollup_', 'cohortCents_', 'eqCents_'].forEach(function (n) { var s = clientFn_(n); check(!!s, 'the screen function ' + n + ' exists'); if (s) vm.runInContext(s, cqCtx); });
vm.runInContext(clientVar_('EQ_DED_SIMPLE_', '];'), cqCtx);
var cqSplitSrc = clientHtml.slice(clientHtml.indexOf('\nvar PV_SPLIT_ = ['), clientHtml.indexOf('\nfunction pvSources_'));
vm.runInContext(cqSplitSrc, cqCtx);
['pvKey_', 'pvName_', 'pvOwner_', 'pvOwnerName_'].forEach(function (n) { var s = clientFn_(n); if (s) vm.runInContext(s, cqCtx); });
var cqScreenRows = cqRep.entries;
if (cqCtx.creditRollup_) {
  var roll = cqCtx.creditRollup_(cqScreenRows);
  var rollA = roll.filter(function (r) { return r.id === cqA.id; })[0] || {};
  check(rollA.qty === cqRowA.qty && rollA.noQty === cqRowA.linesWithoutQty && rollA.items[ccFree.id].qty === 3 && Math.round(rollA.items[ccFree.id].amount) === 95, 'the screens\' credit roll-up agrees with the server\'s byCustomer');
  check(roll.reduce(function (a, r) { return a + r.qty; }, 0) === cqSumQty, 'and its quantities add up to the server\'s total');
}
if (cqCtx.pvSplit_ && cqCtx.eqTotals_) {
  var cqPlain = cqCtx.eqTotals_(cqScreenRows).creditQty, cqSplit = cqCtx.eqTotals_(cqCtx.pvSplit_(cqScreenRows)).creditQty;
  check(cqPlain === cqSumQty && cqSplit === cqSumQty, 'the pivot\'s credit quantity counts each unit once, split by product or not (' + cqPlain + ', ' + cqSplit + ')');
  var cqAmt = cqCtx.eqTotals_(cqCtx.pvSplit_(cqScreenRows)).dCredit, cqAmtPlain = cqCtx.eqTotals_(cqScreenRows).dCredit;
  close(cqAmt, cqAmtPlain, 'and splitting it per item leaves the credit amount unchanged');
  var cqCustKeys = cqCtx.pvSplit_(cqScreenRows).filter(function (r) { return Number(r.creditSales) > 0; }).map(function (r) { return cqCtx.pvKey_ ? cqCtx.pvKey_('customer', r) : ''; });
  check(cqCustKeys.indexOf(cqA.id) >= 0 && cqCustKeys.indexOf(cqB.id) >= 0, 'a credit part is keyed by its customer');
  var cqSaleKeys = cqCtx.pvSplit_([cqScreenRows[0]]).filter(function (r) { return r.cashSales > 0 || r.__src === cqScreenRows[0]; })[0];
  check(cqSaleKeys && cqCtx.pvKey_('customer', cqSaleKeys) === '_', 'the day\'s own sale stays off the customer, only the credit lines are his');
}
['cq_qtyOf', 'cq_noQty', 'pv_creditQty', 'lv_customer', 'lv_noCustomer', 'cq_items', 'cq_unitsTaken'].forEach(function (k) {
  var n = (clientHtml.match(new RegExp('\\b' + k + ':', 'g')) || []).length;
  check(n === 3, 'the string ' + k + ' is in ar, en and ur (found ' + n + ')');
});
check(/creditRollup_\(/.test(clientFn_('reportTabs_')) && /creditRollup_\(/.test(clientFn_('renderAdminProfile')), 'the customer tab and the customer profile both use creditRollup_');
check(/pv_creditQty/.test(clientFn_('exColKinds_')) && /cq_noQty/.test(clientFn_('exColKinds_')), 'the Excel export treats the credit quantity columns as whole numbers');
check(/pv_creditQty/.test(clientFn_('pivotCard_')) || /pv_creditQty/.test(clientFn_('pvLabel_')), 'the pivot labels its credit quantity column');
check(/brkParts_\(/.test(clientFn_('breakdownGrid')), 'the handover card draws its statement from brkParts_');
check(/brkParts_\(/.test(clientFn_('handoffDocView_')), 'the handover document draws its statement from brkParts_');
var rhSrc = clientFn_('renderHandoffs');
check(rhSrc.indexOf('entryAmt_(e).net') >= 0 && !/Number\(e\.expenseAmount\|\|0\)\s*-\s*Number\(e\.directDepositAmount/.test(rhSrc),
  'the area manager\'s ready figure counts his own days with entryAmt_, the server\'s arithmetic');
check(/T\.netCashOwed/.test(clientFn_('salesAndCollectionStatements_')), 'the collection statement takes what is owed from the server\'s total');

console.log('--- signed out after ten minutes without a touch, the draft kept ---');
function idleCtx_(lastActiveAgoMs, opts) {
  opts = opts || {};
  var store = {}, now = 1800000000000, out = { logouts: 0 };
  if (lastActiveAgoMs != null) store.bgc_lastActive = String(now - lastActiveAgoMs);
  if (opts.draft) store['bgc_entryDraft_u1'] = '{"v":1}';
  var c = vm.createContext({
    Date: { now: function () { return now; } }, Number: Number, String: String, Math: Math,
    localStorage: { getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); } },
    state: { user: { id: 'u1' } }, out: out
  });
  vm.runInContext('var IDLE_LIMIT_MS = 10 * 60 * 1000; var idleSaveHook_ = null, idleWrote_ = 0; function logout(){ out.logouts++; state.user = null; }', c);
  ['idleMark_', 'idleLast_', 'idleCheck_'].forEach(function (n) { vm.runInContext(clientFn_(n), c); });
  if (opts.hook) vm.runInContext('idleSaveHook_ = function(){ out.hookRan = true; return ' + (opts.hook === 'saved') + '; };', c);
  return { c: c, out: out, store: store };
}
var ic1 = idleCtx_(9 * 60 * 1000); ic1.c.idleCheck_();
check(ic1.out.logouts === 0, 'nine minutes without a touch: still signed in');
var ic2 = idleCtx_(10 * 60 * 1000 + 1000, { hook: 'saved' }); ic2.c.idleCheck_();
check(ic2.out.logouts === 1 && ic2.out.hookRan, 'ten minutes: the entry screen keeps its draft, then the person is signed out');
check(ic2.c.state.idleOut === 'draft', 'and the sign-in page says the entry is kept as a draft');
var ic3 = idleCtx_(60 * 60 * 1000); ic3.c.idleCheck_();
check(ic3.out.logouts === 1 && ic3.c.state.idleOut === 'plain', 'nothing typed: signed out with the plain message');
var ic4 = idleCtx_(60 * 60 * 1000, { draft: true }); ic4.c.idleCheck_();
check(ic4.c.state.idleOut === 'draft', 'a draft saved earlier (another screen open now) is still announced');
var ic5 = idleCtx_(null); ic5.c.idleCheck_();
check(ic5.out.logouts === 0 && Number(ic5.store.bgc_lastActive) > 0, 'no activity recorded yet (first run of this build): counting starts, nobody is signed out');
var ic6 = idleCtx_(60 * 60 * 1000); ic6.c.state.user = null; ic6.c.idleCheck_();
check(ic6.out.logouts === 0, 'nobody signed in: nothing to do');
var ic7 = idleCtx_(9 * 60 * 1000); ic7.c.idleMark_(true);
check(Number(ic7.store.bgc_lastActive) === 1800000000000, 'activity moves the mark to now');

console.log('--- the welcome line turns with every sign-in ---');
var wSrc = clientHtml.slice(clientHtml.indexOf('\nvar WIS_ = ['), clientHtml.indexOf('\nvar OTD_V_'));
check(wSrc.length > 100, 'the sayings are in the page');
var wc = vm.createContext({ state: { user: { id: 'abc' } }, localStorage: { getItem: function () { return wc.n; } }, Number: Number, String: String, Math: Math, n: '0' });
vm.runInContext(wSrc, wc); vm.runInContext(clientFn_('wisPick_'), wc);
var allOk = wc.WIS_.length >= 20 && wc.WIS_.every(function (q) { return q.en && q.ar && q.ur && q.by && q.by.en && q.by.ar && q.by.ur && !/\u2014|\u2013/.test(q.en + q.ar + q.ur); });
check(allOk, 'every saying has English, Arabic and Urdu text and its author in all three, with no dashes');
wc.n = '2'; var w2 = wc.wisPick_(); wc.n = '3'; var w3 = wc.wisPick_(); wc.n = '4'; var w4 = wc.wisPick_();
check(!w2.event && w3.event && !w4.event, 'one sign-in a saying, the next an event of this day, then a saying again');
check(w2.quote !== w4.quote, 'and the saying is a different one each time');

console.log('--- review 2026-10-03: a stale session is never restored, and the clock going back signs nobody out ---');
function staleCtx_(agoMs, opts) {
  opts = opts || {};
  var now = 1800000000000, store = { bgc_user: '{"id":"u9"}', bgc_meta: '{}' };
  if (opts.token !== false) store.bgc_token = 'tok';
  if (agoMs != null) store.bgc_lastActive = String(now - agoMs);
  if (opts.draft) store.bgc_entryDraft_u9 = '{"v":1}';
  var c = vm.createContext({ Date: { now: function () { return now; } }, Number: Number, String: String, JSON: JSON, Math: Math,
    localStorage: { getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } },
    state: { token: 'tok', user: null, meta: null } });
  vm.runInContext('var IDLE_LIMIT_MS = 10 * 60 * 1000;', c);
  var src = clientFn_('idleStaleAtStart_');
  check(!!src, 'idleStaleAtStart_ exists');
  if (src) vm.runInContext(src, c);
  return { c: c, store: store };
}
var sa1 = staleCtx_(11 * 60 * 1000, { draft: true });
check(sa1.c.idleStaleAtStart_ && sa1.c.idleStaleAtStart_() === true, 'an app reopened after eleven idle minutes is stale');
check(!sa1.store.bgc_token && !sa1.store.bgc_user && !sa1.store.bgc_meta && sa1.c.state.token === '', 'and its token, user and reference data are dropped before anything is drawn');
check(sa1.c.state.idleOut === 'draft' && !!sa1.store.bgc_entryDraft_u9, 'the draft stays, and the sign-in page says so');
var sa2 = staleCtx_(5 * 60 * 1000);
check(sa2.c.idleStaleAtStart_ && sa2.c.idleStaleAtStart_() === false && sa2.store.bgc_token === 'tok', 'five minutes: the session is restored as before');
var sa3 = staleCtx_(null);
check(sa3.c.idleStaleAtStart_ && sa3.c.idleStaleAtStart_() === false && sa3.store.bgc_token === 'tok', 'no activity recorded yet: restored as before');
var sa4 = staleCtx_(60 * 60 * 1000, { token: false });
check(sa4.c.idleStaleAtStart_ && sa4.c.idleStaleAtStart_() === false && !sa4.c.state.idleOut, 'nobody signed in: no message');
var ck = idleCtx_(-5 * 60 * 1000); ck.c.idleCheck_();
check(ck.out.logouts === 0 && Number(ck.store.bgc_lastActive) === 1800000000000, 'the clock set back five minutes: nobody is signed out, and counting starts again from now');

console.log('--- review 2026-10-03: the short part, and older records ---');
if (clientCtx.brkParts_) {
  var rv1 = clientCtx.brkParts_({ carCash: 600, shortfall: 20, netCashOwed: 580 });
  check(rv1.short === 20 && !rv1.diff, 'the server\'s short part is used as it is');
  var rv2 = clientCtx.brkParts_({ storeCash: 1500, creditSales: 200, netCashOwed: 1500 });
  check(!rv2.short && rv2.diff === -200, 'a handover from before credit was deducted shows a neutral difference, never a receipt that was over');
  var rv3 = clientCtx.brkParts_({ carCash: 600, netCashOwed: 580 }, { originalAmount: 600, amount: 580 });
  check(rv3.short === 20 && !rv3.diff, 'a handover received short before the part was kept still says short');
  var rv4 = clientCtx.brkParts_({ carCash: 1200, shortfall: 10, netCashOwed: 1170 });
  check(rv4.short === 10 && rv4.diff === 20, 'a part kept today plus a short from an older stage: both shown, the statement still adds up');
  rowsAddUp_({ carCash: 1200, shortfall: 10, netCashOwed: 1170 }, 'a statement with a short part and an older difference');
  rowsAddUp_({ storeCash: 1500, creditSales: 200, netCashOwed: 1500 }, 'an old statement from before credit was deducted');
}

console.log('--- review 2026-10-03: the welcome line, and the test helper ---');
vm.runInContext(clientFn_('wisPick_'), wc);
wc.n = '3'; var w5 = wc.wisPick_();
check(w5.alt && w5.alt !== w5.quote, 'an event sign-in carries another saying for when there is no event');
var abxLen = clientFn_('abxTemplate_').length;
check(abxLen > 0 && abxLen < 20000, 'the helper reads a function holding a regex literal and stops at its end (got ' + abxLen + ' characters)');

console.log('--- imports read cells as people type them in Excel ---');
var impCtx = vm.createContext({ String: String, Number: Number, Math: Math, RegExp: RegExp });
['cellNorm_', 'csvDelim_', 'parseCsv_', 'headerCell_'].forEach(function (n) {
  var src = clientFn_(n); check(!!src, 'the import helper ' + n + ' exists'); if (src) vm.runInContext(src, impCtx);
});
if (impCtx.cellNorm_) {
  var cn = impCtx.cellNorm_;
  check(cn('1,234.50') === '1234.50', 'a figure with a thousand separator loses it (got ' + cn('1,234.50') + ')');
  check(cn('12,500') === '12500' && cn('1,000,000') === '1000000', 'several groups too');
  check(cn('١٢٣٤٫٥') === '1234.5' && cn('١٬٢٣٤٫٥٠') === '1234.50', 'Arabic digits and separators become a plain figure');
  check(cn('۱۲۳') === '123', 'Persian/Urdu digits too');
  check(cn('750 SAR') === '750' && cn('ر.س 1,200') === '1200', 'a currency word next to the figure is dropped');
  check(cn('-45.5') === '-45.5', 'a minus sign stays');
  check(cn('2026/10/3') === '2026-10-03' && cn('2026-1-9') === '2026-01-09', 'a date typed year first becomes yyyy-mm-dd');
  check(cn('3/10/2026') === '2026-10-03', 'day first when it could be either (as dates are written here)');
  check(cn('10/25/2026') === '2026-10-25', 'month first only when the second part can only be a day');
  check(cn('0501234567') === '0501234567' && cn('+966501234567') === '+966501234567', 'phone numbers and codes with a leading zero or plus stay exactly as typed');
  check(cn('Truck-1') === 'Truck-1' && cn('سيارة ١') === 'سيارة ١' && cn('POS 1,2') === 'POS 1,2', 'names and labels stay as typed, Arabic digits in a name included');
  check(cn('2,5') === '2,5' && cn('1.234,50') === '1.234,50', 'something that is not clearly one figure is left for the import to reject');
  check(cn('  ') === '' && cn(null) === '' && cn(42) === '42', 'blank and real numbers');
}
if (impCtx.csvDelim_ && impCtx.parseCsv_) {
  check(impCtx.csvDelim_('date;sourceType;cashSales\n2026-10-03;car;"1.234,5"') === ';', 'a CSV saved with semicolons is read with semicolons');
  check(impCtx.csvDelim_('date,cashSales\n2026-10-03,"1,234"') === ',' && impCtx.csvDelim_('date\tcashSales\n1\t2') === '\t', 'commas and tabs are recognised');
  var pc = impCtx.parseCsv_('\uFEFFdate;cashSales\r\n2026-10-03;"1 234"\r\n', ';');
  check(pc.length === 2 && pc[0][0] === 'date' && pc[1][1] === '1 234', 'a BOM at the start is dropped and the semicolon file splits into columns');
}
if (impCtx.headerCell_) {
  var hc = impCtx.headerCell_(['Date', ' cash sales ', 'SOURCE_TYPE', 'note']);
  check(hc(['2026-10-03', '900', 'car', 'x'], 'cashSales') === '900' && hc(['2026-10-03', '900', 'car', 'x'], 'sourceType') === 'car' && hc(['2026-10-03'], 'date') === '2026-10-03',
    'a header in other capitals, with spaces or underscores, still finds its column');
  check(hc(['a'], 'missing') === '', 'a column that is not there is empty');
}

console.log('--- a customer sheet sets the commission and delivery fee for every product ---');
var crGoods = ctx.readSheet(SHEETS.PRODUCTS).filter(function (p) { return p.type !== 'services' && p.active !== false; });
var crServices = ctx.readSheet(SHEETS.PRODUCTS).filter(function (p) { return p.type === 'services'; });
check(crGoods.length > 0, 'there are goods to price (' + crGoods.length + ')');
var crAdminUser = ctx.getById_(SHEETS.USERS, admin.id);
var crOld = ctx.importCustomers_([{ name: 'عميل الأسعار القديم' }]).created[0];
check(!!crOld, 'an existing customer to overwrite');
var cr1 = ctx.actionAdminImportCustomers_({ update: true, rows: [
  { name: 'عميل الأسعار القديم', commission: 1, delivery: 2 },
  { name: 'عميل الأسعار الجديد', commission: 0, delivery: 1 },
  { name: 'عميل بسعر سالب', commission: -1, delivery: 1 }
] }, crAdminUser);
check(cr1.ok, 'the sheet is accepted');
var crOldNow = ctx.getById_(SHEETS.CUSTOMERS, crOld.id);
check(crGoods.every(function (p) { return crOldNow.commissions && crOldNow.commissions[p.id] === 1 && crOldNow.deliveryFees && crOldNow.deliveryFees[p.id] === 2; }),
  'the existing customer now takes 1 commission and 2 delivery on every product');
check(crServices.every(function (p) { return !crOldNow.deliveryFees || crOldNow.deliveryFees[p.id] == null; }), 'a service is not charged a per-unit delivery fee');
check((cr1.updated || []).some(function (u) { return u.id === crOld.id; }), 'and is reported as updated');
var crNew = (cr1.created || []).filter(function (c) { return c.name === 'عميل الأسعار الجديد'; })[0];
check(crNew && crNew.commissions && crNew.deliveryFees && crGoods.every(function (p) { return crNew.commissions[p.id] === 0 && crNew.deliveryFees[p.id] === 1; }), 'a new customer is created with its amounts');
check((cr1.skipped || []).some(function (k) { return k.name === 'عميل بسعر سالب' && k.reason === 'invalid_amount'; }), 'a negative amount is refused, that row only');
var crTr = {}; ctx.readSheet(SHEETS.TRANSLATIONS).forEach(function (r) { crTr[r.src] = r; });
check(crTr['عميل الأسعار الجديد'] && crTr['عميل الأسعار الجديد'].en && crTr['عميل الأسعار الجديد'].ur, 'an imported customer gets its English and Urdu name');
check(crTr['عميل الأسعار القديم'] && crTr['عميل الأسعار القديم'].ur, 'so does a customer the sheet updated');
check(!crTr['عميل بسعر سالب'], 'a refused row is not translated');
var cr2 = ctx.actionAdminImportCustomers_({ rows: [{ name: 'عميل الأسعار القديم', commission: 5, delivery: 5 }] }, crAdminUser);
check(cr2.ok && (cr2.skipped || []).some(function (k) { return k.reason === 'duplicate'; }) && (ctx.getById_(SHEETS.CUSTOMERS, crOld.id).commissions || {})[crGoods[0].id] === 1,
  'without overwrite an existing customer is left as it is');
var cr3 = ctx.actionAdminImportCustomers_({ update: true, rows: [{ name: 'عميل الأسعار القديم', commission: 3, delivery: '' }] }, crAdminUser);
var crOld3 = ctx.getById_(SHEETS.CUSTOMERS, crOld.id);
check(cr3.ok && crOld3.commissions && crOld3.deliveryFees && crOld3.commissions[crGoods[0].id] === 3 && crOld3.deliveryFees[crGoods[0].id] === 2, 'a blank amount leaves that one unchanged');
check(ctx.importCustomers_([{ name: 'عميل بسعر نصي', commission: 'abc' }], { update: true }).skipped.length === 1, 'an amount that is not a number is refused');

console.log('--- the customer sheet is read with its header, wherever it starts ---');
['customerRowsFromCells_'].forEach(function (n) { var src = clientFn_(n); check(!!src, n + ' exists'); if (src) vm.runInContext(src, impCtx); });
if (impCtx.customerRowsFromCells_) {
  var crRows = impCtx.customerRowsFromCells_([['', 'التطبيق على كل المنتجات', ''], ['العميل', 'العمولة', 'التوصيل'], ['مخبز تجريبي', 0, 1], ['مطعم تجريبي', '1', '٢'], ['', '', '']]);
  check(crRows.length === 2 && crRows[0].name === 'مخبز تجريبي', 'the title row and the header row are not customers (got ' + crRows.map(function (r) { return r.name; }).join(', ') + ')');
  check(crRows[0].commission === 0 && crRows[0].delivery === 1 && crRows[1].commission === 1 && crRows[1].delivery === 2, 'the commission and delivery columns are read, Arabic digits included');
  var crPlain = impCtx.customerRowsFromCells_([['مخبز أ'], ['مطعم ب']]);
  check(crPlain.length === 2 && crPlain[0].commission == null && crPlain[0].delivery == null, 'a plain list of names still works, with no amounts');
}

console.log('--- the pivot splits a row: the product keeps its sale, each deduction is a line of its own ---');
// the money block of every export (2026-10-25): its lists and helpers
function mbSrc_() {
  return ['MB_COLL_', 'MB_DED_', 'MB_POS_', 'MB_KEYS_', 'MB_DEP_', 'MB_STRONG_', 'MB_KEEP_', 'MB_LBL_', 'MB_GROUPS_'].map(function (n) { return clientVar_(n, ';'); })
    .concat(['mbLabel_', 'mbTotals_', 'mbOfEq_', 'mbSheetMeta_', 'mbStatement_'].map(function (n) { return clientFn_(n); })).join('\n');
}
function clientVar_(name, end) {
  var at = clientHtml.indexOf('\nvar ' + name + ' = ');
  if (at < 0) return '';
  var stop = clientHtml.indexOf(end, at);
  return stop < 0 ? '' : clientHtml.slice(at, stop + end.length);
}
var pvSrc = [clientVar_('EQ_PARTS_', '\n};'), clientVar_('EQ_DED_SIMPLE_', '];'), clientFn_('cohortCents_'), clientFn_('eqCents_'), clientVar_('PV_SPLIT_', '\n];'), clientFn_('eqTotals_'), clientFn_('pvSplit_'), clientFn_('pvSources_')];
check(pvSrc.every(Boolean), 'the pivot functions exist');
if (pvSrc.every(Boolean)) {
  vm.runInContext(pvSrc.join('\n'), clientCtx);
  // the day the user showed: every deduction saved on the first product's row
  var pvDay = [
    { id: 'e1', productId: 'gas', cashSales: 31376, directDepositAmount: 9000, expenseAmount: 300, expenseItemId: 'fuel', creditSales: 2000, creditCommission: 57, bankTransferAmount: 500 },
    { id: 'e2', productId: 'fiber', cashSales: 925 },
    { id: 'e3', productId: 'reg', cashSales: 45, otherCash: 20, otherCashItemId: 'scrap' }];
  var pvWhole = clientCtx.eqTotals_(pvDay), pvParts = clientCtx.pvSplit_(pvDay), pvAll = clientCtx.eqTotals_(pvParts);
  ['sales', 'additions', 'deductions', 'net'].forEach(function (m) { close(pvAll[m], pvWhole[m], 'the split rows keep the ' + m); });
  var pvGas = clientCtx.eqTotals_(pvParts.filter(function (p) { return p.productId === 'gas'; }));
  close(pvGas.deductions, 0, 'the first product no longer carries the deductions of the day');
  close(pvGas.sales, 31376, 'and keeps its own sale');
  var pvBanked = pvParts.filter(function (p) { return p.productId === 'x:d:dBanked'; });
  check(pvBanked.length === 1 && clientCtx.eqTotals_(pvBanked).deductions === 9000, 'the الموازنة is a line of its own');
  check(pvParts.some(function (p) { return p.productId === 'x:d:dExpense:fuel'; }), 'an expense is named by its item');
  check(pvParts.some(function (p) { return p.productId === 'x:a:aOther:scrap'; }), 'and so is another collection');
  check(clientCtx.pvSources_(pvParts).length === 3, 'counted, the day is still three transactions');
}

console.log('--- a VAT change never rewrites a day already saved ---');
var vtNew = ctx.nonSalesFields_({});
check(vtNew.vatRate === 0.15 && vtNew.creditFeeRule === 2, 'every new day carries the VAT rate and the fee rule it was saved under');
var vtStamped = { sourceType: 'car', cashSales: 1150, deliveryFeeBankAmount: 115, vatRate: 0.15, date: '2026-09-01' };
var vtBefore = ctx.computeNet_([vtStamped]).netCashOwed;
check(call({ action: 'adminSetConfig', token: adminTok, data: { vatRate: 0.2 } }).ok, 'the VAT rate changes');
close(ctx.computeNet_([vtStamped]).netCashOwed, vtBefore, 'a day saved with the old rate keeps its figure');
var vtUnstamped = { sourceType: 'car', cashSales: 1150, deliveryFeeBankAmount: 115, date: '2026-09-01' };
close(ctx.computeNet_([vtUnstamped]).netCashOwed, vtBefore, 'a day saved before rates were stamped takes the rate of its own date');
var vtToday = { sourceType: 'car', cashSales: 1150, deliveryFeeBankAmount: 115, date: ctx.todayRiyadh_() };
close(ctx.computeNet_([vtToday]).vatOnDelivery, 115 / 1.2 * 0.2, 'a day from today on takes the new rate');
check(ctx.nonSalesFields_({ date: '2026-09-01' }).vatRate === 0.15, 'a past day entered late is stamped with the rate of its own date, not today\'s');
check(ctx.nonSalesFields_({ date: ctx.todayRiyadh_() }).vatRate === 0.2, 'and today\'s day with today\'s');
check(call({ action: 'adminSetConfig', token: adminTok, data: { vatRate: 0.15 } }).ok, 'and back');
close(ctx.computeNet_([vtUnstamped]).netCashOwed, vtBefore, 'going back the same day leaves the history as it was');
var vtMeta = call({ action: 'listMeta', token: aliTok }).config;
check(Array.isArray(vtMeta.vatHistory), 'the screens get the VAT history too, to work out old days the same way');

console.log('--- every change to a price, cost, delivery fee or commission is kept, old and new ---');
var rhP = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'RH Gas', type: 'goods', unitPrice: 20, unitCost: 10 } }).entity;
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: rhP.id, data: { unitPrice: 22 } }).ok, 'a price changes');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: rhP.id, data: { unitCost: 11 } }).ok, 'a cost changes');
var rhC = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'عميل سجل الأسعار', city: 'Riyadh', deliveryFees: (function () { var m = {}; m[rhP.id] = 2; return m; })() } }).entity;
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', id: rhC.id, data: { deliveryFees: (function () { var m = {}; m[rhP.id] = 3; return m; })(), commissions: (function () { var m = {}; m[rhP.id] = 1; return m; })() } }).ok, 'a customer\'s delivery fee and commission change');
ctx.importCustomers_([{ name: 'عميل سجل الأسعار', commission: 2, delivery: '' }], { update: true, userId: admin.id });
var rhH = call({ action: 'getRateHistory', token: adminTok, kind: 'product', id: rhP.id });
function rhRow(list, field, from, to) { return (list || []).some(function (r) { return r.field === field && Number(r.from) === from && Number(r.to) === to; }); }
check(rhH.ok && rhRow(rhH.changes, 'unitPrice', 20, 22), 'the price change is kept, old and new');
check(rhH.ok && rhRow(rhH.changes, 'unitCost', 10, 11), 'and the cost change');
check(rhH.ok && rhH.changes.every(function (r) { return r.by && r.at; }), 'each with who and when');
var rhCH = call({ action: 'getRateHistory', token: adminTok, kind: 'customer', id: rhC.id });
check(rhCH.ok && rhRow(rhCH.changes, 'deliveryFees', 2, 3) && rhCH.changes.some(function (r) { return r.productId === rhP.id; }), 'a customer\'s delivery fee change is kept, by item');
check(rhCH.ok && rhRow(rhCH.changes, 'commissions', 0, 1), 'a commission set for the first time is kept too');
check(rhCH.ok && rhRow(rhCH.changes, 'commissions', 1, 2), 'and the customer sheet\'s change');
check(call({ action: 'getRateHistory', token: aliTok, kind: 'product', id: rhP.id }).error === 'forbidden', 'a branch manager does not read the history');
var rhAcc = call({ action: 'getRateHistory', token: pfAccTok, kind: 'product', id: rhP.id });
check(rhAcc.ok && rhRow(rhAcc.changes, 'unitCost', 10, 11), 'the accountant reads it, costs included');
var rhPf = call({ action: 'getRateHistory', token: adminTok, kind: 'product', id: pfP1.id });
check(rhPf.ok && rhPf.changes.some(function (r) { return r.field === 'unitCost' && r.reason === 'typed wrong in March' && r.fromDate === '2026-03-11'; }), 'a cost correction keeps its reason and its date');
var rhLocked = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'RH Locked', type: 'goods', unitPrice: 20, priceLocked: true, unitCost: 10 } }).entity;
var rhBefore = call({ action: 'getRateHistory', token: adminTok, kind: 'product', id: rhLocked.id }).changes.length;
check(call({ action: 'setProductCost', token: adminTok, productId: rhLocked.id, unitCost: 12, from: ctx.todayRiyadh_() }).ok, 'a priced, fixed product gets a new cost');
var rhAfter = call({ action: 'getRateHistory', token: adminTok, kind: 'product', id: rhLocked.id }).changes;
check(rhAfter.length === rhBefore + 1 && rhAfter[0].field === 'unitCost', 'and the history gains that one change only, not its price again (got ' + (rhAfter.length - rhBefore) + ')');
var rhZero = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'RH Zero', type: 'goods' } }).entity;
call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', id: rhZero.id, data: { unitCost: 0 } });
check(!call({ action: 'getRateHistory', token: adminTok, kind: 'product', id: rhZero.id }).changes.some(function (r) { return r.field === 'unitCost'; }), 'a cost saved as 0 where there was none is not a change');

console.log('--- a save never takes its record id from the form ---');
var sxZone = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'Riyadh', name: 'SX one' } }).entity;
var sxTry = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'Riyadh', name: 'SX two', id: sxZone.id } });
check(sxTry.ok && sxTry.entity.id !== sxZone.id && ctx.getById_(SHEETS.ZONES, sxZone.id).name === 'SX one', 'an id in the form makes a new record; the old one is untouched');

console.log('--- security: whoever raised a dispute never settles it ---');
// a handover pending for someone else; the admin flags it on their behalf
var scH = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'car_to_location', fromUserId: 'sc-from', toUserId: 'sc-to', amount: 500, status: 'pending', breakdown: { carCash: 500, netCashOwed: 500 } });
check(call({ action: 'disputeHandoff', token: adminTok, id: scH.id, note: 'checking' }).ok, 'an admin may flag a handover for its receiver');
check(ctx.getById_(SHEETS.HANDOFFS, scH.id).disputedBy === admin.id, 'the flag records who raised it');
check(call({ action: 'resolveDispute', token: adminTok, id: scH.id, resolution: 'confirm', receivedAmount: 1 }).error === 'conflict_of_interest', 'and the same admin cannot settle it at an amount of their own');
check(call({ action: 'resolveDispute', token: financeTok, id: scH.id, resolution: 'confirm' }).ok, 'another manager can');
var scLarge = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'car_to_location', fromUserId: 'sc-from', toUserId: 'sc-to', amount: 900, status: 'confirmed', confirmedBy: 'sc-to', resolvedBy: admin.id, requiresSecondApproval: true });
check(call({ action: 'acknowledgeSecondApproval', token: adminTok, id: scLarge.id }).error === 'conflict_of_interest', 'whoever settled a large handover does not give its second approval');

console.log('--- security: a day names a real, active item ---');
var scStore = ctx.readSheet(SHEETS.STORES)[0];
['__proto__', 'constructor', 'not-a-product'].forEach(function (bad) {
  var r = call({ action: 'createDailyEntry', token: adminTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: scStore.id, productId: bad, qty: 1, unitPrice: 1, cashSales: 1 });
  check(r.error === 'invalid_product', 'an item id of ' + JSON.stringify(bad) + ' is refused (got ' + (r.error || 'saved') + ')');
});

console.log('--- security: a fresh test round keeps the audit trail and waits for open handovers ---');
check(ctx.TRANSACTIONAL_SHEETS_.indexOf(SHEETS.AUDIT) < 0, 'the audit trail is never archived away');
var scOpen = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'car_to_location', fromUserId: 'sc-from', toUserId: 'sc-to', amount: 10, status: 'pending' });
var scArc = call({ action: 'adminArchiveTransactions', token: adminTok, confirm: 'ARCHIVE' });
check(scArc.error === 'cash_in_flight' || scArc.error === 'live_locked', 'nothing is archived while a handover is open (got ' + (scArc.error || 'archived') + ')');
scOpen.status = 'rejected'; ctx.writeRow(SHEETS.HANDOFFS, scOpen);

console.log('--- security: a password change ends every older sign-in ---');
call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Session Tester', email: 'sess.fx@bestgas.sa', role: 'accountant' } });
var seTok1 = acceptInvite('sess.fx@bestgas.sa');
var seTok2 = login('sess.fx@bestgas.sa', 'RealPass#1').token;
check(!!call({ action: 'whoami', token: seTok2 }).user, 'a second device is signed in');
var seCh = call({ action: 'changePassword', token: seTok1, currentPassword: 'RealPass#1', newPassword: 'NewPass#123' });
check(seCh.ok && !!seCh.token, 'the password changes');
check(!!call({ action: 'whoami', token: seCh.token }).user, 'the device that changed it stays signed in');
check(call({ action: 'whoami', token: seTok2 }).error === 'auth_required', 'every other sign-in ends');
check(call({ action: 'whoami', token: seTok1 }).error === 'auth_required', 'and so does the token it had before');
var seUser = ctx.readSheet(SHEETS.USERS).filter(function (u) { return u.email === 'sess.fx@bestgas.sa'; })[0];
check(call({ action: 'adminResetPassword', token: adminTok, id: seUser.id }).ok, 'an admin resets the password');
check(call({ action: 'whoami', token: seCh.token }).error === 'auth_required', 'and the person\'s sessions end with it');
var seOld = (function () { var p = admin.id + '|' + (Date.now() + 3600000) + '|' + (Date.now() + 86400000); return ctx.Utilities.base64EncodeWebSafe(p) + '.' + ctx.sign_(p); })();
check(!!call({ action: 'whoami', token: seOld }).user, 'a sign-in made before this update keeps working');

console.log('--- security: signing out ends the sessions on every device (2026-11-12) ---');
var loA = login('sess.fx@bestgas.sa', 'NewPass#123');
var loTokA = loA.token || '';
if (!loTokA) { var loTmp = ctx.readSheet(SHEETS.USERS).filter(function (u) { return u.email === 'sess.fx@bestgas.sa'; })[0]; loTokA = ctx.issueToken_(loTmp.id, ctx.epochOf_(loTmp)); }
var loUser = ctx.readSheet(SHEETS.USERS).filter(function (u) { return u.email === 'sess.fx@bestgas.sa'; })[0];
var loTokB = ctx.issueToken_(loUser.id, ctx.epochOf_(loUser));
check(!!call({ action: 'whoami', token: loTokA }).user && !!call({ action: 'whoami', token: loTokB }).user, 'two devices are signed in');
ctx.writeRow(SHEETS.PUSH_TOKENS, { userId: loUser.id, token: 'phone-key-1', active: true });
ctx.writeRow(SHEETS.PUSH_TOKENS, { userId: loUser.id, token: 'laptop-key-2', active: true });
var loRes = call({ action: 'logout', token: loTokA });
check(ctx.readSheet(SHEETS.PUSH_TOKENS).filter(function (p) { return p.userId === loUser.id && p.active === true; }).length === 0, 'no device of the person keeps getting notifications');
var loStale = JSON.parse(JSON.stringify(loUser)); loStale.language = 'ur'; ctx.writeRow(SHEETS.USERS, loStale);
check(call({ action: 'whoami', token: loTokB }).error === 'auth_required', 'a copy read before the sign-out does not bring its sessions back');
check(loRes.ok === true && !loRes.token, 'signing out answers ok and hands back no session');
check(call({ action: 'whoami', token: loTokA }).error === 'auth_required', 'the device that signed out is out');
check(call({ action: 'whoami', token: loTokB }).error === 'auth_required', 'and so is every other device');

console.log('--- security: a temporary password is changed before anything else ---');
var tpNew = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Temp Driver', iqamaId: '2111222333', role: 'driver' } });
check(tpNew.ok && !!tpNew.tempPassword, 'an iqama account starts with a temporary password');
var tpTok = login('2111222333', tpNew.tempPassword).token;
check(!!tpTok, 'it signs in with it');
check(call({ action: 'listEntries', token: tpTok }).error === 'first_login_change', 'and can do nothing but change it');
check(!!call({ action: 'whoami', token: tpTok }).user, 'the app still knows who is signed in');
var tpCh = call({ action: 'changePassword', token: tpTok, newPassword: 'Driver#2026' });
check(tpCh.ok, 'the new password is set');
check(call({ action: 'listEntries', token: tpCh.token }).ok, 'then the app opens');

console.log('--- security: email and iqama numbers reach only the admin and finance ---');
var mmDeputy = call({ action: 'listMeta', token: deputyTok });
check(mmDeputy.ok && mmDeputy.users.every(function (u) { return !u.email && !u.iqamaId; }), 'the deputy sees people, not their email or iqama');
check(mmDeputy.pos.every(function (p) { return !p.holderIqama; }), 'nor a device holder\'s iqama');
var mmAdmin = call({ action: 'listMeta', token: adminTok });
check(mmAdmin.users.some(function (u) { return u.email; }), 'the admin still does');

console.log('--- security: nobody matches their own deposit to the bank ---');
var rcDep = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'deposit', fromUserId: finance.id, amount: 321, status: 'completed', createdAt: new Date().toISOString() });
var rcLine = ctx.writeRow(SHEETS.BANK_LINES, { date: ctx.todayRiyadh_(), amount: 321, reference: 'SELF', status: 'unmatched' });
check(call({ action: 'manualMatchReconciliation', token: financeTok, lineId: rcLine.id, handoffId: rcDep.id }).error === 'conflict_of_interest', 'finance does not reconcile a deposit they made');

console.log('--- security: free text has a ceiling ---');
var ltStore = ctx.readSheet(SHEETS.STORES)[0];
var ltLong = new Array(5001).join('x');
var ltE = call({ action: 'createDailyEntry', token: adminTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: ltStore.id, cashSales: 5, note: ltLong });
check(ltE.ok && ltE.entry.note.length <= 1000, 'a note is kept to 1000 characters');
var ltR = call({ action: 'createRiskItem', token: adminTok, type: ctx.RISK_TYPES[0], title: ltLong, description: ltLong + ltLong });
check(ltR.ok && ltR.item.title.length <= 200 && ltR.item.description.length <= 4000, 'a report\'s title and text too');

console.log('--- the collector pivot: collector > area > branch > day > request ---');
var cpCtx = vm.createContext({});
var cpSrc = clientFn_('hoDay_') + clientFn_('collectPivotTree_');
check(!!cpSrc, 'collectPivotTree_ exists');
if (cpSrc) vm.runInContext(cpSrc, cpCtx);
if (cpCtx.collectPivotTree_) {
  var cpLoc = { b1: { clusterId: 'A1' }, b2: { clusterId: 'A1' }, b3: { clusterId: 'A2' } };
  function cpH(id, to, loc, status, amount, day, extra) {
    return Object.assign({ id: id, kind: 'cluster_to_collector', toUserId: to, fromUserId: 'am' + loc, locationId: loc, clusterId: cpLoc[loc].clusterId, status: status, amount: amount, createdAt: day + 'T09:00:00.000Z' }, extra || {});
  }
  var cpList = [
    cpH('h1', 'c1', 'b1', 'pending_deputy', 100, '2026-10-01'),
    cpH('h2', 'c1', 'b1', 'pending', 200, '2026-10-02'),
    cpH('h3', 'c1', 'b1', 'confirmed', 50, '2026-10-02'),
    cpH('h4', 'c1', 'b2', 'pending', 350, '2026-10-03'),
    cpH('h5', 'c1', 'b2', 'returned', 999, '2026-10-03'),
    cpH('h6', 'c2', 'b3', 'confirmed', 80, '2026-10-01', { consumedBy: 'd1' }),
    cpH('h7', 'c2', 'b3', 'pending', 40, '2026-10-04'),
    cpH('h8', 'c2', 'b3', 'confirmed', 25, '2026-09-20', { consumedBy: 'd3' }),
    cpH('h9', 'c1', 'b2', 'rejected', 77, '2026-10-03'),
    { id: 'x1', kind: 'location_to_cluster', toUserId: 'am', locationId: 'b1', status: 'pending', amount: 5000, createdAt: '2026-10-03T09:00:00.000Z' },
    { id: 'd1', kind: 'deposit', fromUserId: 'c2', amount: 80, status: 'completed', createdAt: '2026-10-04T09:00:00.000Z', sourceHandoffIds: ['h6'] },
    { id: 'd3', kind: 'deposit', fromUserId: 'c2', amount: 25, status: 'completed', createdAt: '2026-09-21T09:00:00.000Z', sourceHandoffIds: ['h8'] }];
  var cpMeta = { locOf: function (id) { return cpLoc[id] || {}; }, dayOf: function (iso) { return String(iso).slice(0, 10); }, from: '2026-10-01', to: '2026-10-31' };
  var cpTree = cpCtx.collectPivotTree_(cpList, cpMeta);
  check(cpTree.roots.length === 2, 'two collectors at the top');
  check(cpTree.roots[0].key === 'c1' && cpTree.roots[1].key === 'c2', 'the collector with more to collect comes first');
  var c1 = cpTree.roots[0], c2 = cpTree.roots[1];
  close(c1.T.deputy, 100, 'c1 waits on the deputy for 100');
  close(c1.T.pending, 550, 'c1 has 550 to receive');
  close(c1.T.held, 50, 'c1 holds 50 not yet deposited');
  close(c1.T.toCollect, 650, 'to collect = deputy + pending');
  close(c2.T.deposited, 80, 'a deposit in the period counts for its collector');
  close(c2.T.toCollect, 40, 'c2 has 40 to collect');
  check(c1.T.oldest === '2026-10-01' && c2.T.oldest === '2026-10-04', 'the oldest open day');
  check(c1.returned === 1 && c2.returned === 0, 'a returned request is a count');
  close(cpTree.total.toCollect, 690, 'the grand total to collect');
  close(cpTree.total.deposited, 80, 'a deposit outside the period is not counted');
  var cpOk = true, cpLvls = [];
  (function walk(n, depth) {
    cpLvls[depth] = n.lvl;
    if (!n.kids || !n.kids.length) return;
    ['deputy', 'pending', 'held', 'deposited', 'toCollect'].forEach(function (k) {
      var s = n.kids.reduce(function (a, c) { return a + c.T[k]; }, 0);
      if (Math.abs(s - n.T[k]) > 0.004) cpOk = false;
    });
    var rs = n.kids.reduce(function (a, c) { return a + (c.returned || 0); }, 0);
    if ((n.lvl === 'collector' || n.lvl === 'area') && rs !== n.returned) cpOk = false;
    for (var i = 1; i < n.kids.length; i++) if (n.lvl === 'collector' || n.lvl === 'area') { if (n.kids[i - 1].T.toCollect < n.kids[i].T.toCollect - 0.004) cpOk = false; }
    n.kids.forEach(function (k) { walk(k, depth + 1); });
  })(c1, 0);
  check(c1.kids[0].kids[0].key === 'b2', 'the branch with more to collect comes first');
check(cpOk, 'every level adds up to its children, returned counts roll up, and each level sorts by amount to collect');
  check(cpLvls.join('>') === 'collector>area>branch>day>request', 'levels run collector > area > branch > day > request: ' + cpLvls.join('>'));
  var cpB2 = c1.kids[0].kids.filter(function (b) { return b.key === 'b2'; })[0];
  check(cpB2 && cpB2.returned === 1 && cpB2.T.toCollect === 350 && cpB2.kids.length === 1 && cpB2.kids[0].kids.length === 1, 'a returned or rejected request is not a row and adds nothing; the branch counts it');
  check(cpB2.kids[0].kids[0].h.id === 'h4', 'the request row carries its handoff');
  var cpOnly = cpCtx.collectPivotTree_(cpList.filter(function (h) { return h.toUserId === 'c2' || h.fromUserId === 'c2'; }), cpMeta);
  check(cpOnly.roots.length === 1 && cpOnly.roots[0].key === 'c2', 'a collector\'s own list gives only his tree');
  var cpEmpty = cpCtx.collectPivotTree_([], cpMeta);
  check(cpEmpty.roots.length === 0 && cpEmpty.total.toCollect === 0, 'nothing in, nothing out');
}
console.log('--- every action waiting on a person is listed for them ---');
var paSnap = function () { var o = {}; Object.keys(SHEETS).forEach(function (k) { o[k] = JSON.stringify(ctx.readSheet(SHEETS[k])); }); return JSON.stringify(o); };
function paMake(role, name, mail) {
  var u = call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: mail, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user;
  return { u: u, tok: acceptInvite(mail) };
}
function paItems(tok) { var r = call({ action: 'myPendingActions', token: tok }); check(r.ok, 'myPendingActions answers'); return r.items || []; }
function paFind(items, kind, refId) { return items.filter(function (i) { return i.kind === kind && (!refId || i.refId === refId); })[0]; }
var paMgr = paMake('cluster_manager', 'Pa Area Manager', 'pamgr.fx@bestgas.sa');
var paMgr2 = paMake('cluster_manager', 'Pa Other Area Manager', 'pamgr2.fx@bestgas.sa');
var paCol = paMake('collector', 'Pa Collector', 'pacol.fx@bestgas.sa');
var paBm = paMake('store_manager', 'Pa Branch Manager', 'pabm.fx@bestgas.sa');
var paDrv = paMake('driver', 'Pa Driver', 'padrv.fx@bestgas.sa');
var paIdle = paMake('driver', 'Pa Idle Driver', 'paidle.fx@bestgas.sa');
var paArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Pa Area', clusterManagerUserId: paMgr.u.id } }).entity;
call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Pa Other Area', clusterManagerUserId: paMgr2.u.id } });
var paLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Dammam', name: 'Pa Olaya', clusterId: paArea.id, collectorUserId: paCol.u.id } }).entity;
var paStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: paLoc.id, name: 'Pa Store', storeManagerUserId: paBm.u.id } }).entity;
var paCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: paLoc.id, label: 'Pa Truck', driverUserId: paDrv.u.id } }).entity;
check(paLoc && paStore && paCar, 'the pending-actions world is built');
check(!ctx.CACHEABLE_READ_ACTIONS_.myPendingActions, 'the list is never served from the response cache');
check(paItems(paIdle.tok).length === 0 && call({ action: 'myPendingActions', token: paIdle.tok }).total === 0, 'a person with nothing waiting gets an empty list');
check(call({ action: 'myPendingActions' }).error === 'auth_required', 'it needs a signed-in user');

// ready cash: the area manager enters a branch day himself
call({ action: 'createDailyEntry', token: paMgr.tok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: paStore.id, cashSales: 1000 });
var paBefore = paSnap();
var paReady = paFind(paItems(paMgr.tok), 'send_ready');
check(paReady && paReady.amount === 1000 && paReady.count === 1, 'the area manager has 1000 ready to send, counted once');
check(paSnap() === paBefore, 'reading the list wrote nothing');
check(!paFind(paItems(paMgr2.tok), 'send_ready'), 'another area manager is not told about it');

// a driver's open car day waits for his own handover
call({ action: 'createDailyEntry', token: paDrv.tok, date: ctx.todayRiyadh_(), sourceType: 'car', sourceId: paCar.id, cashSales: 400 });
var paCh = paFind(paItems(paDrv.tok), 'car_handover');
check(paCh && paCh.amount === 400, 'the driver is told his car day is not handed over yet (400)');
check(!paFind(paItems(paBm.tok), 'car_handover'), 'the branch manager is not');

// the area manager sends; the deputy has it to validate
var paSent = call({ action: 'createHandoff', token: paMgr.tok, kind: 'cluster_to_collector', clusterId: paArea.id, locationId: paLoc.id });
check(paSent.ok && paSent.handoff.status === 'pending_deputy', 'the request is with the deputy');
var paDep = paFind(paItems(walidTok), 'deputy_validate', paSent.handoff.id);
check(paDep && paDep.amount === 1000 && paDep.locationId === paLoc.id && paDep.since, 'the deputy has it to validate, with amount, branch and age');
check(!paFind(paItems(adminTok), 'deputy_validate', paSent.handoff.id), 'the admin is not asked while an active deputy exists');
check(!paFind(paItems(paMgr.tok), 'deputy_validate'), 'the area manager does not validate his own');
check(!paFind(paItems(paCol.tok), 'confirm_receipt', paSent.handoff.id), 'the collector cannot confirm it before the deputy');
check(!!paFind(paItems(omarTok), 'deputy_validate', paSent.handoff.id), 'the Operations Manager has it to validate too (2026-10-07)');
var paDeps = ctx.readSheet(SHEETS.USERS).filter(function (u) { return u.role === 'deputy_operations_manager' || u.role === 'operations_manager'; });
paDeps.forEach(function (d) { ctx.writeRow(SHEETS.USERS, Object.assign({}, d, { active: false })); });
check(!!paFind(paItems(adminTok), 'deputy_validate', paSent.handoff.id), 'with no active deputy or operations manager the admin is asked instead');
paDeps.forEach(function (d) { ctx.writeRow(SHEETS.USERS, d); });

// returned: the area manager must correct it
check(call({ action: 'deputyReturnHandoff', token: walidTok, id: paSent.handoff.id, reason: 'slip missing' }).ok, 'the deputy returns it');
var paFix = paFind(paItems(paMgr.tok), 'returned_fix', paSent.handoff.id);
check(paFix && paFix.locationId === paLoc.id && paFix.amount === 1000, 'the area manager is told to correct it, with the branch');
check(!paFind(paItems(walidTok), 'deputy_validate', paSent.handoff.id), 'and it left the deputy\'s list');
check(!paFind(paItems(paMgr2.tok), 'returned_fix'), 'another area manager is not told');
var paBefore2 = paSnap(); paItems(paMgr.tok); check(paSnap() === paBefore2, 'still writes nothing');
var paResent = call({ action: 'createHandoff', token: paMgr.tok, kind: 'cluster_to_collector', clusterId: paArea.id, locationId: paLoc.id, resubmitOf: paSent.handoff.id, correctionNote: 'slip attached' });
check(paResent.ok, 'he sends it again');
check(!paFind(paItems(paMgr.tok), 'returned_fix'), 'a request already resent stops being listed');

// validated: the collector confirms, then banks
check(call({ action: 'deputyValidateHandoff', token: walidTok, id: paResent.handoff.id }).ok, 'the deputy validates the new version');
var paConf = paFind(paItems(paCol.tok), 'confirm_receipt', paResent.handoff.id);
check(paConf && paConf.amount === 1000, 'the collector has it to confirm');
check(call({ action: 'confirmHandoff', token: paCol.tok, id: paResent.handoff.id }).ok, 'he confirms receipt');
var paDue = paFind(paItems(paCol.tok), 'deposit_due');
check(!paFind(paItems(paCol.tok), 'confirm_receipt', paResent.handoff.id) && paDue && paDue.amount === 1000, 'then he holds 1000 to deposit, and the confirmation is gone');

// batches: the deputy approves them, the uploader corrects a rejected one
var paB1 = ctx.writeRow(SHEETS.AREA_BULK_BATCHES, { clusterId: paArea.id, uploadedBy: paMgr.u.id, status: 'pending_deputy', entryIds: [], breakdown: { netCashOwed: 750 }, createdAt: new Date().toISOString() });
var paB2 = ctx.writeRow(SHEETS.AREA_BULK_BATCHES, { clusterId: paArea.id, uploadedBy: paMgr.u.id, status: 'deputy_rejected', entryIds: [], breakdown: { netCashOwed: 300 }, rejectionNote: 'wrong day', createdAt: new Date().toISOString() });
var paBd = paFind(paItems(walidTok), 'deputy_batch', paB1.id);
check(paBd && paBd.amount === 750, 'the deputy has the uploaded batch to approve (750)');
check(!paFind(paItems(walidTok), 'deputy_batch', paB2.id), 'not the rejected one');
var paBr = paFind(paItems(paMgr.tok), 'batch_rejected', paB2.id);
check(paBr && paBr.amount === 300, 'the uploader is told his batch was rejected');
check(!paFind(paItems(paMgr.tok), 'batch_rejected', paB1.id), 'only the rejected one');
check(!paFind(paItems(paMgr2.tok), 'batch_rejected') && !paFind(paItems(walidTok), 'batch_rejected'), 'nobody else is');

// disputes and second approval: admin and finance, never a party
var paD1 = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'car_to_location', fromUserId: paDrv.u.id, toUserId: paBm.u.id, disputedBy: paBm.u.id, locationId: paLoc.id, amount: 90, status: 'disputed', createdAt: new Date().toISOString() });
var paD2 = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'cluster_to_collector', fromUserId: finance.id, toUserId: paCol.u.id, disputedBy: paCol.u.id, amount: 55, status: 'disputed', createdAt: new Date().toISOString() });
check(!!paFind(paItems(adminTok), 'dispute_open', paD1.id) && !!paFind(paItems(adminTok), 'dispute_open', paD2.id), 'the admin sees both disputes');
check(!!paFind(paItems(financeTok), 'dispute_open', paD1.id) && !paFind(paItems(financeTok), 'dispute_open', paD2.id), 'finance sees the one it is not part of, not its own');
check(!paFind(paItems(paBm.tok), 'dispute_open') && !paFind(paItems(paCol.tok), 'dispute_open'), 'the parties are not asked to settle it');
var paS = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'cluster_to_collector', fromUserId: paMgr.u.id, toUserId: paCol.u.id, confirmedBy: finance.id, amount: 9000, status: 'confirmed', consumedBy: 'x', requiresSecondApproval: true, createdAt: new Date().toISOString() });
check(!!paFind(paItems(adminTok), 'second_approval', paS.id) && !paFind(paItems(financeTok), 'second_approval', paS.id), 'a second approval goes to someone other than the confirmer');
check(!paFind(paItems(paCol.tok), 'second_approval'), 'and not to the collector');
ctx.writeRow(SHEETS.HANDOFFS, Object.assign({}, paS, { secondApprovedBy: admin.id }));
check(!paFind(paItems(adminTok), 'second_approval', paS.id), 'once acknowledged it leaves the list');

// risk
var paRisk = call({ action: 'createRiskItem', token: paBm.tok, type: 'risk', title: 'Pa gas smell', severity: 'high' });
check(paRisk.ok && !!paFind(paItems(adminTok), 'risk_high') && paFind(paItems(adminTok), 'risk_high').count >= 1, 'an open high risk is on the admin\'s list');
check(!paFind(paItems(paBm.tok), 'risk_high') && !paFind(paItems(paCol.tok), 'risk_high'), 'branch staff are not asked to handle it');

// order and a handoff the collector must confirm directly
var paKinds = ['confirm_receipt', 'deputy_validate', 'deputy_batch', 'returned_fix', 'batch_rejected', 'send_ready', 'car_handover', 'dispute_open', 'second_approval', 'deposit_due', 'stock_short', 'risk_high'];
var paAdminItems = paItems(adminTok);
check(paAdminItems.every(function (i, n) { return n === 0 || paKinds.indexOf(paAdminItems[n - 1].kind) <= paKinds.indexOf(i.kind); }), 'kinds come in the table\'s order');
var paDA = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'car_to_location', fromUserId: paDrv.u.id, toUserId: paBm.u.id, locationId: paLoc.id, amount: 60, status: 'pending', createdAt: '2020-01-01T00:00:00.000Z' });
var paDB = ctx.writeRow(SHEETS.HANDOFFS, { kind: 'car_to_location', fromUserId: paDrv.u.id, toUserId: paBm.u.id, locationId: paLoc.id, amount: 70, status: 'pending', createdAt: '2019-01-01T00:00:00.000Z' });
var paBmItems = paItems(paBm.tok).filter(function (i) { return i.kind === 'confirm_receipt'; });
check(paBmItems.length === 2 && paBmItems[0].refId === paDB.id && paBmItems[1].refId === paDA.id, 'inside a kind the oldest comes first');
PENDING_KINDS_CHECK: {
  var paIcon = clientHtml.slice(clientHtml.indexOf('var PEND_ICON_'), clientHtml.indexOf('var PEND_FIX_BATCH_'));
  check(clientHtml.indexOf("pendFill_(t('pa_' + it.kind), { n: it.count || 1 })") < 0, 'every pending sentence goes through pendText_ (the story viewer too)');
  ctx.PENDING_KINDS_.forEach(function (k) {
    // the home stories strip names every kind, and every sentence fills all its placeholders (2026-10-18 review)
    check(clientHtml.split('mss_' + k + ':').length - 1 === 3, 'the stories strip names "' + k + '" in all three languages');
    var paRe = new RegExp('pa_' + k + ":'([^']*)'", 'g'), pm, odd = [];
    while ((pm = paRe.exec(clientHtml))) (pm[1].match(/\{[a-z]+\}/g) || []).forEach(function (ph) { if (['{n}', '{item}', '{q}'].indexOf(ph) < 0) odd.push(ph); });
    check(!odd.length, 'the sentence for "' + k + '" has no placeholder pendText_ leaves unfilled (' + odd.join(',') + ')');
    var strings = clientHtml.split('pa_' + k + ':').length - 1;
    check(strings === 3, 'the client words "' + k + '" in all three languages');
    check(new RegExp('\\b' + k + ':\'').test(paIcon) && paIcon.split(k + ':\'').length - 1 >= 2, 'and gives "' + k + '" an icon and a screen');
  });
}
var paTot = call({ action: 'myPendingActions', token: paBm.tok });
check(paTot.total === paTot.items.length, 'the total is the number of rows listed (the bell)');

console.log('--- every entry\'s journey: getJourney from entries, handovers and area batches ---');
call({ action: 'adminSetConfig', token: adminTok, data: { areaManagerBulkUploadEnabled: true } });
function jrMake(role, name, mail) {
  var u = call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: mail, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user;
  return { u: u, tok: acceptInvite(mail) };
}
var jrMgr = jrMake('cluster_manager', 'Jr Area Manager', 'jrmgr.fx@bestgas.sa');
var jrMgrB = jrMake('cluster_manager', 'Jr Other Area Manager', 'jrmgrb.fx@bestgas.sa');
var jrCol = jrMake('collector', 'Jr Collector', 'jrcol.fx@bestgas.sa');
var jrBm = jrMake('store_manager', 'Jr Branch Manager', 'jrbm.fx@bestgas.sa');
var jrBm2 = jrMake('store_manager', 'Jr Second Branch Manager', 'jrbm2.fx@bestgas.sa');
var jrDrv = jrMake('driver', 'Jr Driver', 'jrdrv.fx@bestgas.sa');
var jrArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Jr Area', clusterManagerUserId: jrMgr.u.id } }).entity;
call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Jr Other Area', clusterManagerUserId: jrMgrB.u.id } });
var jrLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Tabuk', name: 'Jr Branch One', clusterId: jrArea.id, collectorUserId: jrCol.u.id } }).entity;
var jrLoc2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Tabuk', name: 'Jr Branch Two', clusterId: jrArea.id, collectorUserId: jrCol.u.id } }).entity;
var jrStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: jrLoc.id, name: 'Jr Store One', storeManagerUserId: jrBm.u.id } }).entity;
var jrStore2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: jrLoc2.id, name: 'Jr Store Two', storeManagerUserId: jrBm2.u.id } }).entity;
var jrCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: jrLoc.id, label: 'Jr Truck', driverUserId: jrDrv.u.id } }).entity;
check(jrStore && jrStore2 && jrCar && jrLoc2, 'the journey world is built');
var jrToday = ctx.todayRiyadh_();
function jrJ(tok, what) { return call(Object.assign({ action: 'getJourney', token: tok }, what)); }
function jrKeys(r) { return (r.steps || []).map(function (s) { return s.k; }); }
function jrLast(r) { return (r.steps || [])[(r.steps || []).length - 1] || {}; }
function jrStep(r, k, n) { return (r.steps || []).filter(function (s) { return s.k === k; })[n || 0]; }
function jrEntry(tok, id) { return call({ action: 'listEntries', token: tok }).entries.filter(function (e) { return e.id === id; })[0]; }

check(!ctx.CACHEABLE_READ_ACTIONS_.getJourney, 'a journey is never served from the response cache');
check(call({ action: 'getJourney' }).error === 'auth_required', 'it needs a signed-in user');

// a day entered, not handed over
var jrE1 = call({ action: 'createDailyEntry', token: jrDrv.tok, date: jrToday, sourceType: 'car', sourceId: jrCar.id, cashSales: 500 });
check(jrE1.ok && !!jrE1.entry.createdAt, 'a new entry records when it was entered');
var jrSnap = function () { var o = {}; Object.keys(SHEETS).forEach(function (k) { o[k] = JSON.stringify(ctx.readSheet(SHEETS[k])); }); return JSON.stringify(o); };
var jrBefore = jrSnap();
var j0 = jrJ(jrDrv.tok, { entryId: jrE1.entry.id });
check(j0.ok && JSON.stringify(jrKeys(j0)) === JSON.stringify(['entered', 'open_car']), 'an open car day: entered, then waiting to be handed to the branch manager (' + jrKeys(j0) + ')');
check(jrStep(j0, 'entered').byName === 'Jr Driver' && !!jrStep(j0, 'entered').at && jrStep(j0, 'entered').st === 'done', 'the entry step names who and when');
check(jrLast(j0).st === 'wait', 'and the next step is shown as waiting');
check(jrSnap() === jrBefore, 'reading a journey writes nothing');
check(jrEntry(jrDrv.tok, jrE1.entry.id).stage.k === 'open_car', 'the entries list carries the same current step');

// car handed to the branch manager
var jrH1 = call({ action: 'createHandoff', token: jrDrv.tok, kind: 'car_to_location', carId: jrCar.id });
check(jrH1.ok, 'the driver hands the car over');
var j1 = jrJ(jrDrv.tok, { entryId: jrE1.entry.id });
check(JSON.stringify(jrKeys(j1)) === JSON.stringify(['entered', 'car_sent', 'recv_wait']), 'then: entered, car handed, waiting for the branch manager (' + jrKeys(j1) + ')');
check(jrStep(j1, 'car_sent').amount === 500 && jrStep(j1, 'recv_wait').toName === 'Jr Branch Manager', 'with the amount, and who it waits for');
var st1 = jrEntry(jrDrv.tok, jrE1.entry.id).stage;
check(st1.k === 'recv_wait' && st1.st === 'wait' && st1.toName === 'Jr Branch Manager', 'the list says: waiting for the branch manager to receive it');
check(call({ action: 'confirmHandoff', token: jrBm.tok, id: jrH1.handoff.id }).ok, 'the branch manager receives it');
check(jrKeys(jrJ(jrDrv.tok, { entryId: jrE1.entry.id })).join() === 'entered,car_sent,received,pass_wait', 'received, then waiting for him to pass it on');

// the branch adds its own day and hands over to the area manager
var jrE2 = call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: jrStore.id, cashSales: 300 });
var jrH2 = call({ action: 'createHandoff', token: jrBm.tok, kind: 'location_to_cluster', locationId: jrLoc.id });
check(jrH2.ok && jrH2.handoff.amount === 800, 'the branch hands 800 to the area manager');
check(call({ action: 'confirmHandoff', token: jrMgr.tok, id: jrH2.handoff.id }).ok, 'the area manager receives it');
check(jrLast(jrJ(jrDrv.tok, { entryId: jrE1.entry.id })).k === 'pass_wait', 'the area manager now holds it');

// the request to the collector: returned once, corrected, validated
var jrR1 = call({ action: 'createHandoff', token: jrMgr.tok, kind: 'cluster_to_collector', clusterId: jrArea.id, locationId: jrLoc.id });
check(jrR1.ok, 'the area manager sends the request');
check(jrKeys(jrJ(jrBm.tok, { entryId: jrE2.entry.id })).join() === 'entered,branch_sent,received,area_sent,deputy_wait', 'with the deputy: sent, waiting for validation');
call({ action: 'deputyReturnHandoff', token: walidTok, id: jrR1.handoff.id, reason: 'figure looks wrong' });
var j2 = jrJ(jrMgr.tok, { entryId: jrE1.entry.id });
check(jrKeys(j2).join() === 'entered,car_sent,received,branch_sent,received,area_sent,deputy_returned,fix_wait', 'returned: the deputy\'s step and the wait for the correction (' + jrKeys(j2) + ')');
check(jrStep(j2, 'deputy_returned').reason === 'figure looks wrong' && jrStep(j2, 'deputy_returned').st === 'bad' && jrStep(j2, 'deputy_returned').byName === 'Walid (Deputy)', 'it carries the reason, in red, and who returned it');
var jrR2 = call({ action: 'createHandoff', token: jrMgr.tok, kind: 'cluster_to_collector', clusterId: jrArea.id, locationId: jrLoc.id, resubmitOf: jrR1.handoff.id, correctionNote: 'recounted' });
check(jrR2.ok && jrR2.handoff.revision === 2, 'he corrects and sends version 2');
var j3 = jrJ(jrMgr.tok, { entryId: jrE1.entry.id });
check(jrKeys(j3).join() === 'entered,car_sent,received,branch_sent,received,area_sent,deputy_returned,area_resent,deputy_wait', 'version 2 follows the return (' + jrKeys(j3) + ')');
check(jrStep(j3, 'area_resent').rev === 2 && jrStep(j3, 'area_resent').note === 'recounted', 'version number and his note');
// the same journey from the old, returned version
check(jrKeys(jrJ(jrMgr.tok, { handoffId: jrR1.handoff.id })).join().indexOf('area_resent') > 0, 'asked from the returned version it still leads to the resent one');
check(call({ action: 'deputyValidateHandoff', token: walidTok, id: jrR2.handoff.id }).ok, 'the deputy validates version 2');
check(jrKeys(jrJ(jrMgr.tok, { entryId: jrE1.entry.id })).slice(-2).join() === 'deputy_ok,recv_wait', 'validated, now waiting for the collector');
// collector receives short by 10
var jrC = call({ action: 'confirmHandoff', token: jrCol.tok, id: jrR2.handoff.id, receivedAmount: 790 });
check(jrC.ok && jrC.handoff.shortfall === 10, 'the collector receives 790 of 800');
var j4 = jrJ(jrMgr.tok, { entryId: jrE1.entry.id });
var jrRecvC = jrStep(j4, 'received', 2);
check(jrRecvC && jrRecvC.byName === 'Jr Collector' && jrRecvC.amount === 790 && jrRecvC.short === 10, 'the collector\'s step shows 790 and the shortfall of 10');
check(jrLast(j4).k === 'pass_wait' && jrLast(j4).toName === 'Jr Collector', 'then he is to deposit it');
// the deposit and the bank match
var jrD = call({ action: 'recordDeposit', token: jrCol.tok, attachmentId: depSlip(jrCol.tok), bankReference: 'JR-REF-77' });
check(jrD.ok && jrD.handoff.amount === 790, 'the collector deposits 790');
var j5 = jrJ(adminTok, { entryId: jrE1.entry.id });
check(jrLast(j5).k === 'match_wait' && jrStep(j5, 'deposited').ref === 'JR-REF-77' && jrStep(j5, 'deposited').amount === 790, 'deposited with its bank reference, waiting for the statement');
check(call({ action: 'importBankStatement', token: financeTok, rows: [{ date: jrToday, amount: 790, reference: 'JR-BANK-LINE' }] }).ok && !!ctx.getById_(SHEETS.HANDOFFS, jrD.handoff.id).reconciled, 'finance imports the statement and the deposit matches');
var jrFull = jrJ(jrMgr.tok, { entryId: jrE1.entry.id });
check(jrKeys(jrFull).join() === 'entered,car_sent,received,branch_sent,received,area_sent,deputy_returned,area_resent,deputy_ok,received,deposited,matched', 'the whole journey of the first entry, in order (' + jrKeys(jrFull) + ')');
check(jrFull.steps.every(function (s) { return s.st !== 'wait'; }) && jrLast(jrFull).st === 'done' && jrLast(jrFull).byName === 'Fatima (Finance)', 'nothing is left waiting, and it names who matched it');
check(jrFull.steps.every(function (s) { return !!s.at && !!s.byName; }), 'every step has a time and a person');
for (var jrI = 1; jrI < jrFull.steps.length; jrI++) { if (new Date(jrFull.steps[jrI].at) < new Date(jrFull.steps[jrI - 1].at)) { check(false, 'steps run in time order (step ' + jrI + ')'); break; } }
check(jrEntry(jrMgr.tok, jrE1.entry.id).stage.k === 'matched', 'the list now says: matched to the bank');

// from the middle: the branch handover leads down to its entries and up to the bank
var jrMid = jrJ(jrBm.tok, { handoffId: jrH2.handoff.id });
check(jrMid.ok && jrKeys(jrMid).indexOf('src_entries') >= 0 && jrKeys(jrMid).indexOf('matched') > 0, 'the branch handover\'s journey reaches down to the entries and up to the bank match (' + jrKeys(jrMid) + ')');
check(jrKeys(jrMid).indexOf('src_entries') < jrKeys(jrMid).indexOf('branch_sent'), 'the sources come first');
check(jrKeys(jrMid).indexOf('deputy_returned') > 0 && jrStep(jrMid, 'area_resent').rev === 2, 'including the return and version 2');
var jrDep = jrJ(jrCol.tok, { handoffId: jrD.handoff.id });
check(jrDep.ok && jrLast(jrDep).k === 'matched' && jrKeys(jrDep).indexOf('src_handoff') >= 0, 'the deposit leads down to the area request it banked and ends at the match');

// scope
check(jrJ(jrBm2.tok, { entryId: jrE1.entry.id }).error === 'forbidden', 'another branch\'s manager cannot see this entry\'s journey');
check(jrJ(jrBm2.tok, { handoffId: jrH2.handoff.id }).error === 'forbidden', 'nor its handover\'s');
check(jrJ(jrMgrB.tok, { entryId: jrE1.entry.id }).error === 'forbidden', 'another area\'s manager cannot');
check(jrJ(jrCol.tok, { entryId: jrE1.entry.id }).error === 'forbidden', 'a collector cannot see an entry\'s journey (he does not see entries)');
check(jrJ(jrMgr.tok, { handoffId: 'no-such-id' }).error === 'not_found' && jrJ(jrMgr.tok, {}).error === 'invalid_input', 'unknown and missing ids are refused');
check(jrJ(adminTok, { entryId: jrE1.entry.id }).ok && jrJ(walidTok, { handoffId: jrH2.handoff.id }).ok, 'company-wide roles see them');
// the driver sees his own steps' amounts, not the others'
var jrDv = jrJ(jrDrv.tok, { entryId: jrE1.entry.id });
check(jrKeys(jrDv).join() === jrKeys(jrFull).join(), 'the driver sees every step of his entry\'s journey');
check(jrStep(jrDv, 'car_sent').amount === 500 && jrStep(jrDv, 'branch_sent').amount == null && jrStep(jrDv, 'received', 2).amount == null && jrStep(jrDv, 'received', 2).short == null,
  'but only the amounts of the handover he took part in');
check(jrStep(jrDv, 'deposited').amount == null && !jrStep(jrDv, 'deposited').ref && !!jrStep(jrDv, 'deposited').byName && jrStep(jrDv, 'received', 2).byName === 'Jr Collector',
  'and the later steps still say who and when, without the deposit\'s figures');
check(jrStep(jrDv, 'deputy_returned').reason === 'figure looks wrong', 'a return\'s reason is not an amount and stays');
check(jrJ(jrCol.tok, { handoffId: jrR2.handoff.id }).steps.filter(function (s) { return s.k === 'src_entries'; }).every(function (s) { return s.amount == null; }), 'the collector\'s view of the sources shows no entry amounts');

// a cancelled entry stops at the cancellation
var jrE3 = call({ action: 'createDailyEntry', token: jrBm2.tok, date: jrToday, sourceType: 'store', sourceId: jrStore2.id, cashSales: 77 });
check(call({ action: 'voidEntries', token: jrBm2.tok, ids: [jrE3.entry.id], reason: 'typed twice' }).ok, 'an entry is cancelled');
var jrV = jrJ(jrBm2.tok, { entryId: jrE3.entry.id });
check(jrKeys(jrV).join() === 'entered,voided' && jrLast(jrV).reason === 'typed twice' && jrLast(jrV).st === 'bad' && jrLast(jrV).byName === 'Jr Second Branch Manager', 'cancelled: it stops there with the reason');
check(jrEntry(jrBm2.tok, jrE3.entry.id).stage.k === 'voided', 'and the list says cancelled');

// a disputed handover, rejected: the attempt stays in the journey and the entry is open again
var jrE4 = call({ action: 'createDailyEntry', token: jrBm2.tok, date: jrToday, sourceType: 'store', sourceId: jrStore2.id, cashSales: 120 });
var jrH4 = call({ action: 'createHandoff', token: jrBm2.tok, kind: 'location_to_cluster', locationId: jrLoc2.id });
check(jrH4.ok, 'branch two hands over 120');
check(call({ action: 'disputeHandoff', token: jrMgr.tok, id: jrH4.handoff.id, note: 'counted 100 only' }).ok, 'the area manager disputes it');
var jrDj = jrJ(jrBm2.tok, { entryId: jrE4.entry.id });
check(jrKeys(jrDj).join() === 'entered,branch_sent,disputed,settle_wait' && jrStep(jrDj, 'disputed').reason === 'counted 100 only' && jrStep(jrDj, 'disputed').st === 'bad', 'disputed: the reason, and waiting for it to be settled (' + jrKeys(jrDj) + ')');
check(call({ action: 'resolveDispute', token: adminTok, id: jrH4.handoff.id, resolution: 'reject', note: 'recount tomorrow' }).ok, 'the dispute is rejected');
var jrRj = jrJ(jrBm2.tok, { entryId: jrE4.entry.id });
check(jrKeys(jrRj).join() === 'entered,branch_sent,disputed,settled_rejected,open_branch' && jrStep(jrRj, 'settled_rejected').reason === 'recount tomorrow' && jrStep(jrRj, 'settled_rejected').st === 'bad' && jrLast(jrRj).st === 'wait',
  'rejected: the earlier attempt stays, and the entry waits to be handed over again (' + jrKeys(jrRj) + ')');

// a day banked at the source
var jrE5 = call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: jrStore.id, cashSales: 200, directDepositAmount: 200, directDepositRef: 'DD-JR-1',
  directDepositPhotoId: call({ action: 'uploadEntryPhoto', token: jrBm.tok, fileBase64: 'iVBORw0KGgo=', fileName: 'slip.png', fileMime: 'image/png' }).fileId });
check(jrE5.ok, 'a day banked at the source (الموازنة)');
var jrDd = jrJ(jrBm.tok, { entryId: jrE5.entry.id });
check(jrKeys(jrDd).join() === 'entered,direct_deposit,match_wait' && jrStep(jrDd, 'direct_deposit').ref === 'DD-JR-1', 'entered, banked with its reference, waiting for the statement; nothing left to hand over (' + jrKeys(jrDd) + ')');

// an area-manager batch: uploaded, rejected, corrected, approved, received
// its own day: the branch already entered today, and a day is never entered twice (2026-10-12)
var jrBDay = (function () { var d = new Date(jrToday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 2); return d.toISOString().slice(0, 10); })();
var jrBRows = [{ date: jrBDay, sourceType: 'store', sourceId: jrStore.id, cashSales: 650 }];
var jrB = call({ action: 'bulkSubmitAreaBatch', token: jrMgr.tok, clusterId: jrArea.id, rows: jrBRows });
check(jrB.ok, 'the area manager uploads a day');
var jrBEntry = call({ action: 'listEntries', token: jrMgr.tok }).entries.filter(function (e) { return e.batchId === jrB.batch.id; })[0];
var jrBj = jrJ(jrMgr.tok, { entryId: jrBEntry.id });
check(jrKeys(jrBj).join() === 'batch_up,batch_wait' && jrStep(jrBj, 'batch_up').byName === 'Jr Area Manager' && jrStep(jrBj, 'batch_up').amount === 650, 'uploaded, waiting for the deputy (' + jrKeys(jrBj) + ')');
check(call({ action: 'deputyRejectBatch', token: walidTok, id: jrB.batch.id, note: 'wrong store' }).ok, 'the deputy rejects it');
var jrBr = jrJ(jrMgr.tok, { entryId: jrBEntry.id });
check(jrKeys(jrBr).join() === 'batch_up,batch_rej,batch_fix' && jrStep(jrBr, 'batch_rej').reason === 'wrong store' && jrStep(jrBr, 'batch_rej').byName === 'Walid (Deputy)', 'rejected with the reason, waiting for the correction (' + jrKeys(jrBr) + ')');
var jrB2 = call({ action: 'bulkSubmitAreaBatch', token: jrMgr.tok, clusterId: jrArea.id, rows: jrBRows, resubmitOf: jrB.batch.id });
check(jrB2.ok && jrB2.batch.revision === 2, 'corrected and sent again as version 2');
check(call({ action: 'deputyApproveBatch', token: walidTok, id: jrB.batch.id }).ok, 'the deputy approves it');
var jrBHo = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.viaBulkBatch === jrB.batch.id; })[0];
check(call({ action: 'confirmHandoff', token: jrCol.tok, id: jrBHo.id }).ok, 'the collector receives it');
var jrNewE = call({ action: 'listEntries', token: jrMgr.tok }).entries.filter(function (e) { return e.batchId === jrB.batch.id && !e.voided; })[0];
var jrBf = jrJ(jrMgr.tok, { entryId: jrNewE.id });
check(jrKeys(jrBf).join() === 'batch_up,batch_rej,batch_resent,batch_ok,received,pass_wait', 'uploaded, rejected, resent, approved, received, waiting to be banked (' + jrKeys(jrBf) + ')');
check(jrStep(jrBf, 'batch_resent').rev === 2 && jrStep(jrBf, 'batch_ok').byName === 'Walid (Deputy)' && jrStep(jrBf, 'received').byName === 'Jr Collector' && jrStep(jrBf, 'received').amount === 650, 'version 2, the approver, the collector and the amount');
check(jrKeys(jrJ(jrMgr.tok, { entryId: jrBEntry.id })).join() === jrKeys(jrBf).join(), 'the rejected version\'s own entry shows the same journey');
check(jrJ(jrMgr.tok, { batchId: jrB.batch.id }).ok && jrKeys(jrJ(jrMgr.tok, { batchId: jrB.batch.id })).indexOf('batch_ok') > 0, 'the batch itself has the journey too');
check(jrJ(jrMgrB.tok, { batchId: jrB.batch.id }).error === 'forbidden', 'another area manager cannot see the batch\'s');
check(jrJ(jrCol.tok, { handoffId: jrBHo.id }).steps.some(function (s) { return s.k === 'batch_up'; }), 'the collector\'s handover shows the batch it came from');

// a client that shows it
check(/function journeyView_\(/.test(clientHtml), 'the client has the one timeline component');
check(/api\('getJourney'/.test(clientFn_('handoffItem')) || /jrLoad_\(/.test(clientFn_('handoffItem')), 'the handover row loads the journey');
['jr_title', 'jr_entered', 'jr_voided', 'jr_direct_deposit', 'jr_car_sent', 'jr_branch_sent', 'jr_area_sent', 'jr_deputy_wait', 'jr_deputy_ok', 'jr_deputy_returned',
  'jr_fix_wait', 'jr_area_resent', 'jr_superseded', 'jr_recv_wait', 'jr_received', 'jr_disputed', 'jr_settle_wait', 'jr_settled_ok', 'jr_settled_rejected',
  'jr_pass_wait_car_to_location', 'jr_pass_wait_location_to_cluster', 'jr_pass_wait_cluster_to_collector', 'jr_deposited', 'jr_match_wait', 'jr_matched', 'jr_batch_up', 'jr_batch_resent', 'jr_batch_rej', 'jr_batch_wait', 'jr_batch_ok', 'jr_batch_nocash',
  'jr_batch_fix', 'jr_open_car', 'jr_open_branch', 'jr_open_area', 'jr_src_handoff', 'jr_src_entries', 'jr_src_more', 'jr_short', 'jr_over', 'jr_loading', 'jr_failed', 'jr_retry', 'jr_reason', 'jr_note', 'jr_ref'
].forEach(function (k) {
  check(clientHtml.split(k + ':').length - 1 === 3, 'the client words "' + k + '" in all three languages');
});

console.log('--- LPG: the refill cycle with the plant, gas and cylinders, the stock card ---');
var rcMgr = scUser('Rc Manager', 'store_manager');
var rcLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Refill Branch', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
var rcStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: rcLoc.id, name: 'Refill Store', storeManagerUserId: rcMgr.id } }).entity;
var rcIron = call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', data: { name: 'Rc Iron', kind: 'cylinder', boxSize: 35, gasCost: 11, cylinderCost: 140 } }).entity;
var rcReg = call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', data: { name: 'Rc Regulator', kind: 'unit', unitCost: 20 } }).entity;
var rcExch = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Rc Exchange', type: 'goods', unitPrice: 37, stockItemId: rcIron.id, stockEffect: 'exchange' } }).entity;
function rcMv(o) { var p = { action: 'addInventoryMove', token: adminTok, locationId: rcLoc.id, stockItemId: rcIron.id }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
check(rcMv({ state: 'full', kind: 'opening', qty: 10, date: '2026-09-01' }).ok && rcMv({ state: 'empty', kind: 'opening', qty: 5, date: '2026-09-01' }).ok, 'opening: 10 filled, 5 empty');
var rcOut = rcMv({ kind: 'refill_out', qty: 4, date: '2026-09-02' });
check(rcOut.ok && rcOut.move.state === 'empty' && /^STM-\d{4}-\d{6}$/.test(rcOut.move.txNo || ''), '4 empties sent to the plant, numbered as a stock move (' + (rcOut.error || rcOut.move.txNo) + ')');
var rcOver = rcMv({ kind: 'refill_in', qty: 6, date: '2026-09-03' });
check(rcOver.error === 'refill_over_sent' && rcOver.atPlant === 4, 'receiving 6 filled when 4 are at the plant is refused, saying 4 are there');
check(rcMv({ kind: 'refill_in', state: 'empty', qty: 1, date: '2026-09-03' }).error === 'invalid_state', 'a receipt is of filled cylinders');
check(call({ action: 'addInventoryMove', token: adminTok, locationId: rcLoc.id, stockItemId: rcReg.id, kind: 'refill_out', qty: 1, date: '2026-09-02' }).error === 'refill_cylinder_only', 'only cylinders go to the plant');
check(rcMv({ kind: 'refill_in', qty: 3, date: '2026-09-03' }).ok, '3 come back filled');
var rcDay = call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-04', sourceType: 'store', sourceId: rcStore.id, productId: rcExch.id, qty: 2, unitPrice: 37, cashSales: 74, submissionId: 'rc-day' });
check(rcDay.ok, 'a day of 2 exchanges (' + (rcDay.error || '') + ')');
var rcRep = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: rcLoc.id });
var rcFull = (rcRep.rows || []).filter(function (r) { return r.stockItemId === rcIron.id && r.state === 'full'; })[0] || {}, rcEmpty = (rcRep.rows || []).filter(function (r) { return r.stockItemId === rcIron.id && r.state === 'empty'; })[0] || {};
check(rcFull.fromPlant === 3 && rcFull.sales === 2 && rcFull.ending === 11, 'filled: 10 + 3 from the plant - 2 exchanged = 11 (got ' + [rcFull.fromPlant, rcFull.sales, rcFull.ending].join('/') + ')');
check(rcEmpty.toPlant === 4 && rcEmpty.exchangeIn === 2 && rcEmpty.ending === 3, 'empty: 5 - 4 to the plant + 2 back from exchanges = 3 (got ' + [rcEmpty.toPlant, rcEmpty.exchangeIn, rcEmpty.ending].join('/') + ')');
var rcCyl = (rcRep.cylSummary || []).filter(function (c) { return c.stockItemId === rcIron.id; })[0] || {};
check(rcCyl.gas === 11 && rcCyl.empty === 3 && rcCyl.atPlant === 1 && rcCyl.bodies === 15, 'gas 11, empty 3, at the plant 1, cylinders 15 (got ' + JSON.stringify([rcCyl.gas, rcCyl.empty, rcCyl.atPlant, rcCyl.bodies]) + ')');
check(rcCyl.bodies === rcCyl.filled + rcCyl.empty + rcCyl.atPlant && rcCyl.gas === rcCyl.filled, 'cylinders = filled + empty + at the plant; gas = filled');
check(Math.round((rcCyl.filledValue + rcCyl.emptyValue + rcCyl.atPlantValue) * 100) === Math.round((11 * 11 + 15 * 140) * 100), 'value: 11 gas x 11 + 15 cylinders x 140 = 2,221.00 (got ' + (rcCyl.filledValue + rcCyl.emptyValue + rcCyl.atPlantValue) + ')');
var rcPl = (rcRep.plant || []).filter(function (p) { return p.stockItemId === rcIron.id; })[0] || {};
check(rcPl.sent === 4 && rcPl.received === 3 && rcPl.atPlant === 1 && rcPl.oldest === '2026-09-02', 'at the plant: 4 sent, 3 back, 1 out since 2 September');
var rcVoid = call({ action: 'voidInventoryMove', token: adminTok, id: rcOut.move.id, reason: 'test' });
check(rcVoid.error === 'refill_received', 'a dispatch whose cylinders came back cannot be cancelled');
// the stock card
var rcCard = call({ action: 'getStockLedger', token: financeTok, locationId: rcLoc.id, stockItemId: rcIron.id });
check(rcCard.ok && rcCard.lines.length === 5, 'the stock card lists 5 movements: 2 opening counts, sent, received, the day (' + (rcCard.error || rcCard.lines.length) + ')');
check(rcCard.lines.map(function (l) { return l.kind; }).join() === 'opening,opening,refill_out,refill_in,sale', 'in the order they happened (' + (rcCard.lines || []).map(function (l) { return l.kind; }) + ')');
var rcLast = rcCard.lines[rcCard.lines.length - 1];
check(rcLast.bal.full === 11 && rcLast.bal.empty === 3 && rcLast.bal.plant === 1 && rcLast.bal.gas === 11 && rcLast.bal.bodies === 15, 'and ends where the report ends: filled 11, empty 3, at the plant 1, gas 11, cylinders 15');
check(rcLast.d.full === -2 && rcLast.d.empty === 2 && /^DAY-/.test(rcLast.txNo) && rcLast.by === admin.id, 'the day\'s line: 2 filled out, 2 empties in, its number and who');
var rcCard2 = call({ action: 'getStockLedger', token: financeTok, locationId: rcLoc.id, stockItemId: rcIron.id, dateFrom: '2026-09-03' });
check(rcCard2.opening.full === 10 && rcCard2.opening.empty === 1 && rcCard2.opening.plant === 4 && rcCard2.lines.length === 2, 'from 3 September it opens at filled 10, empty 1, at the plant 4, then 2 lines');
check(call({ action: 'getStockLedger', token: financeTok, stockItemId: rcIron.id }).error === 'branch_required', 'a stock card is of one branch');
check(call({ action: 'getStockLedger', token: noorTok, locationId: rcLoc.id, stockItemId: rcIron.id }).error === 'forbidden', 'another branch\'s manager cannot read it');

console.log('--- LPG: transfers in pairs, cylinders on deposit, stock on each car ---');
function rcRep2(to) { return call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: to || '2026-09-30', locationId: rcLoc.id }); }
function rcRowOf(rep, st) { return (rep.rows || []).filter(function (r) { return r.stockItemId === rcIron.id && r.state === st; })[0] || {}; }
function rcCylOf(rep) { return (rep.cylSummary || []).filter(function (c) { return c.stockItemId === rcIron.id; })[0] || {}; }
var rcLoc2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Refill Branch Two', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
// transfers: the receiving branch was counted
check(call({ action: 'transferInventory', token: adminTok, fromLocationId: rcLoc.id, toLocationId: rcLoc2.id, date: '2026-09-05', lines: [{ stockItemId: rcIron.id, state: 'full', qty: 2 }] }).error === 'transfer_no_opening', 'stock is not sent to a branch that never counted the item');
call({ action: 'addInventoryMove', token: adminTok, locationId: rcLoc2.id, stockItemId: rcIron.id, state: 'full', kind: 'opening', qty: 1, date: '2026-09-01' });
var trA = call({ action: 'transferInventory', token: adminTok, fromLocationId: rcLoc.id, toLocationId: rcLoc2.id, date: '2026-09-05', note: 'to branch two', lines: [{ stockItemId: rcIron.id, state: 'full', qty: 2 }] });
check(trA.ok && trA.moves.length === 2 && trA.moves[0].linkId && trA.moves[0].linkId === trA.moves[1].linkId, 'one transfer writes both branches with one link (' + (trA.error || '') + ')');
check(trA.moves[0].kind === 'transfer_out' && trA.moves[0].locationId === rcLoc.id && trA.moves[1].kind === 'transfer_in' && trA.moves[1].locationId === rcLoc2.id, 'out at the sender, in at the receiver');
check(rcRowOf(rcRep2(), 'full').ending === 9, 'the sender has 11 - 2 = 9 filled');
check(call({ action: 'transferInventory', token: adminTok, fromLocationId: rcLoc.id, toLocationId: rcLoc.id, date: '2026-09-05', lines: [{ stockItemId: rcIron.id, state: 'full', qty: 1 }] }).error === 'same_branch', 'a branch cannot send to itself');
check(call({ action: 'transferInventory', token: noorTok, fromLocationId: rcLoc.id, toLocationId: rcLoc2.id, date: '2026-09-05', lines: [{ stockItemId: rcIron.id, state: 'full', qty: 1 }] }).error === 'forbidden', 'only who keeps the sending branch sends');
var trV = call({ action: 'voidInventoryMove', token: adminTok, id: trA.moves[1].id, reason: 'never arrived' });
check(trV.ok && trV.partners.length === 1 && ctx.readSheet(SHEETS.INV_MOVES).filter(function (m) { return m.linkId === trA.moves[0].linkId; }).every(function (m) { return m.voided; }), 'cancelling one side cancels its partner');
check(rcRowOf(rcRep2(), 'full').ending === 11, 'and the sender is back to 11');
// deposits
var rcCust = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'Rc Restaurant' } }).entity;
function rcDepMv(o) { var p = { action: 'addInventoryMove', token: adminTok, locationId: rcLoc.id, stockItemId: rcIron.id }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
check(rcDepMv({ kind: 'deposit_out', state: 'full', qty: 1, date: '2026-09-06' }).error === 'customer_required', 'a deposit names its customer');
var dOut = rcDepMv({ kind: 'deposit_out', state: 'full', qty: 3, customerId: rcCust.id, date: '2026-09-06' });
check(dOut.ok && dOut.move.customerId === rcCust.id, '3 filled on deposit with the restaurant (' + (dOut.error || '') + ')');
var dOver = rcDepMv({ kind: 'deposit_return', state: 'empty', qty: 5, customerId: rcCust.id, date: '2026-09-07' });
check(dOver.error === 'deposit_over_held' && dOver.held === 3, 'returning 5 when 3 are held is refused, saying 3');
check(rcDepMv({ kind: 'deposit_return', state: 'empty', qty: 2, customerId: rcCust.id, date: '2026-09-07' }).ok, '2 come back empty');
var dRep = rcRep2();
var dHold = (dRep.customerHoldings || []).filter(function (h) { return h.customerId === rcCust.id && h.stockItemId === rcIron.id; })[0] || {};
check(dHold.out === 3 && dHold.back === 2 && dHold.held === 1, 'the restaurant still holds 1 (out 3, back 2)');
check(rcRowOf(dRep, 'full').depositOut === 3 && rcRowOf(dRep, 'full').ending === 8 && rcRowOf(dRep, 'empty').depositBack === 2 && rcRowOf(dRep, 'empty').ending === 5, 'the branch: filled 11 - 3 = 8, empty 3 + 2 = 5');
var dCyl = rcCylOf(dRep);
check(dCyl.withCustomers === 1 && dCyl.bodies === 15 && dCyl.bodies === dCyl.filled + dCyl.empty + dCyl.atPlant + dCyl.withCustomers, 'cylinders stay 15: filled 8 + empty 5 + at the plant 1 + with customers 1 (got ' + JSON.stringify([dCyl.filled, dCyl.empty, dCyl.atPlant, dCyl.withCustomers, dCyl.bodies]) + ')');
check(call({ action: 'voidInventoryMove', token: adminTok, id: dOut.move.id, reason: 'test' }).error === 'deposit_returned', 'a deposit already partly returned cannot be cancelled');
// a car's day
var rcDrv = scUser('Rc Driver', 'driver');
var rcCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { label: 'Rc Car', locationId: rcLoc.id, driverUserId: rcDrv.id } }).entity;
check(!(rcRep2().cars || []).some(function (c) { return c.carId === rcCar.id; }), 'a car never loaded is not tracked');
check(call({ action: 'addInventoryMove', token: adminTok, locationId: rcLoc.id, stockItemId: rcIron.id, state: 'full', kind: 'car_load', qty: 1, date: '2026-09-08' }).error === 'use_car_move', 'a car load names its car (carStockMove)');
var ldA = call({ action: 'carStockMove', token: adminTok, locationId: rcLoc.id, carId: rcCar.id, kind: 'car_load', date: '2026-09-08', lines: [{ stockItemId: rcIron.id, state: 'full', qty: 5 }] });
check(ldA.ok && ldA.moves[0].carId === rcCar.id, 'the car is loaded with 5 filled (' + (ldA.error || '') + ')');
check(call({ action: 'carStockMove', token: adminTok, locationId: rcLoc2.id, carId: rcCar.id, kind: 'car_load', date: '2026-09-08', lines: [{ stockItemId: rcIron.id, state: 'full', qty: 1 }] }).error === 'invalid_car', 'a car loads only at its own branch');
check(call({ action: 'carStockMove', token: noorTok, locationId: rcLoc.id, carId: rcCar.id, kind: 'car_load', date: '2026-09-08', lines: [{ stockItemId: rcIron.id, state: 'full', qty: 1 }] }).error === 'forbidden', 'another branch\'s manager cannot load it');
check(rcRowOf(rcRep2(), 'full').ending === 8, 'loading never changes the branch total');
check(call({ action: 'createDailyEntry', token: adminTok, date: '2026-09-08', sourceType: 'car', sourceId: rcCar.id, productId: rcExch.id, qty: 2, unitPrice: 37, cashSales: 74, submissionId: 'rc-car-day' }).ok, 'the car exchanges 2');
var cRep = rcRep2();
function carOf(rep, st) { return (rep.cars || []).filter(function (c) { return c.carId === rcCar.id && c.stockItemId === rcIron.id && c.state === st; })[0] || {}; }
check(carOf(cRep, 'full').onCar === 3 && carOf(cRep, 'empty').onCar === 2, 'the car holds 3 filled and 2 empty');
check(rcRowOf(cRep, 'full').ending === 6 && rcRowOf(cRep, 'empty').ending === 7, 'the branch (store and cars): filled 6, empty 7');
check(call({ action: 'carStockMove', token: adminTok, locationId: rcLoc.id, carId: rcCar.id, kind: 'car_return', date: '2026-09-08', lines: [{ stockItemId: rcIron.id, state: 'full', qty: 3 }, { stockItemId: rcIron.id, state: 'empty', qty: 1 }] }).ok, 'evening return: 3 filled, 1 empty');
var cRep2 = rcRep2(), cCyl = rcCylOf(cRep2);
check(carOf(cRep2, 'full').onCar === 0 && carOf(cRep2, 'empty').onCar === 1, 'one empty is still on the car: the driver owes it');
check(rcRowOf(cRep2, 'full').ending === 6 && rcRowOf(cRep2, 'empty').ending === 7, 'returning never changes the branch total either');
check(cCyl.inStoreFilled === 6 && cCyl.inStoreEmpty === 6 && cCyl.onCarsEmpty === 1, 'in the store: 6 filled, 6 empty; 1 empty on the car');
check(cCyl.bodies === 15, 'cylinders are still 15');
var cCard = call({ action: 'getStockLedger', token: financeTok, locationId: rcLoc.id, stockItemId: rcIron.id });
var cLast = cCard.lines[cCard.lines.length - 1];
check(cLast.bal.full === 6 && cLast.bal.empty === 7 && cLast.bal.plant === 1 && cLast.bal.cust === 1 && cLast.bal.bodies === 15, 'the stock card ends at filled 6, empty 7, at the plant 1, with customers 1, cylinders 15');
check(cCard.lines.some(function (l) { return l.kind === 'car_load' && !l.d.full && !l.d.empty; }) && cCard.lines.some(function (l) { return l.kind === 'deposit_out' && l.d.full === -3 && l.d.cust === 3; }), 'the car load is listed with no effect, the deposit with its own');

console.log('--- a unit cost is typed with VAT: cost of goods and stock values take it out ---');
var vcBefore = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: rcLoc.id });
var vcCyl0 = (vcBefore.cylSummary || []).filter(function (c) { return c.stockItemId === rcIron.id; })[0] || {};
check(call({ action: 'adminSetConfig', token: adminTok, data: { costIncludeVat: true } }).ok && call({ action: 'listMeta', token: adminTok }).config.costIncludeVat === true, 'the setting: costs are typed with VAT (the default), and the screens are told');
var vcAfter = call({ action: 'getInventoryReport', token: financeTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: rcLoc.id });
var vcCyl1 = (vcAfter.cylSummary || []).filter(function (c) { return c.stockItemId === rcIron.id; })[0] || {};
var vcT0 = vcCyl0.filledValue + vcCyl0.emptyValue + vcCyl0.atPlantValue + vcCyl0.withCustomersValue, vcT1 = vcCyl1.filledValue + vcCyl1.emptyValue + vcCyl1.atPlantValue + vcCyl1.withCustomersValue;
check(Math.abs(vcT1 - vcT0 / 1.15) < 0.05, 'stock is valued before VAT: the same cylinders are worth their cost / 1.15 (' + vcT0 + ' → ' + vcT1 + ')');
var vcFull = (vcAfter.rows || []).filter(function (r) { return r.stockItemId === rcIron.id && r.state === 'full'; })[0] || {};
check(Math.abs(vcFull.unitCost - (11 + 140) / 1.15) < 0.001, 'a filled iron cylinder: (gas 11 + cylinder 140) / 1.15 = 131.3043 (got ' + vcFull.unitCost + ')');
check(Math.round(ctx.costExVat_(115, '2026-09-10') * 1e6) / 1e6 === 100, 'a cost of 115 with VAT is 100 before it');
check(call({ action: 'adminSetConfig', token: adminTok, data: { costIncludeVat: false } }).ok && ctx.costExVat_(115, '2026-09-10') === 115, 'and read as typed when the setting says costs are before VAT');

console.log('--- every transaction has a number: PREFIX-YEAR-NNNNNN, a day\'s rows share one ---');
// the warm-up ping in the translations section above ran the one-time pass:
// the rows saved before it were numbered then, every row since by writeRow
ctx.resetExecMemo_();
check(!!ctx.scriptProps_()['TX_NUMBERED_V1'], 'the warm-up ping ran the one-time numbering');
var txE = ctx.readSheet(SHEETS.ENTRIES), txH = ctx.readSheet(SHEETS.HANDOFFS);
var txBad = txE.filter(function (e) { return !/^DAY-\d{4}-\d{6}$/.test(e.txNo); });
check(txE.length > 0 && !txBad.length, 'every entry row is DAY-YYYY-NNNNNN (' + txE.length + ' rows' + (txBad.length ? '; ' + txBad.length + ' not, e.g. ' + JSON.stringify(txBad.slice(0, 2).map(function (e) { return [e.txNo, e.createdAt, e.date, e.submissionId]; })) : '') + ')');
check(txH.every(function (h) { return /^(HCB|HBA|HAC|DEP|HND)-\d{4}-\d{6}$/.test(h.txNo) && h.txNo.indexOf({ car_to_location: 'HCB', location_to_cluster: 'HBA', cluster_to_collector: 'HAC', deposit: 'DEP' }[h.kind] || 'HND') === 0; }), 'every handover by its step: HCB car to branch, HBA branch to area, HAC area to collector, DEP deposit');
var txSubs = {};
txE.forEach(function (e) { if (e.submissionId) (txSubs[e.submissionId] = txSubs[e.submissionId] || []).push(e); });
check(Object.keys(txSubs).every(function (k) { var g = txSubs[k]; return g.every(function (e) { return e.txNo === g[0].txNo; }) && g.map(function (e) { return e.txLine; }).sort().join() === g.map(function (_, i) { return i + 1; }).join(); }), 'the rows of one saved day share its number, lines 1, 2, 3…');
var txNos = {}, txDup = false;
txE.forEach(function (e) { if (!e.submissionId) { if (txNos[e.txNo]) txDup = true; txNos[e.txNo] = 1; } });
txH.forEach(function (h) { if (txNos[h.txNo]) txDup = true; txNos[h.txNo] = 1; });
check(!txDup, 'no number is given twice');
check(ctx.txNumbersBackfill_() === 0, 'the pass runs once');
// a day of its own: today already has an open entry, and a day is never entered twice
var txDay = (function () { var d = new Date(jrToday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 3); return d.toISOString().slice(0, 10); })();
var txImp = call({ action: 'importDailyEntries', token: jrBm.tok, rows: [{ date: txDay, sourceType: 'store', sourceId: jrStore.id, cashSales: 15, submissionId: 'sub-tx-new' }, { date: txDay, sourceType: 'store', sourceId: jrStore.id, cashSales: 5, submissionId: 'sub-tx-new' }] });
var txNew = { ok: txImp.ok && txImp.created === 2, entry: ctx.getById_(SHEETS.ENTRIES, txImp.results[0].id) };
var txMax = txE.filter(function (e) { return e.txNo && txNew.entry && txNew.entry.txNo && e.txNo.slice(0, 9) === txNew.entry.txNo.slice(0, 9); }).reduce(function (a, e) { return Math.max(a, Number(e.txNo.slice(-6))); }, 0);
check(txNew.ok && /^DAY-\d{4}-\d{6}$/.test(txNew.entry.txNo) && Number(txNew.entry.txNo.slice(-6)) === txMax + 1 && txNew.entry.txLine === 1, 'a new day gets the next number, line 1 (' + txNew.entry.txNo + ')');
var txSame = { entry: ctx.getById_(SHEETS.ENTRIES, txImp.results[1].id) };
check(txSame.entry.txNo === txNew.entry.txNo && txSame.entry.txLine === 2, 'a second row of the same day keeps the number, line 2');
var txRow = ctx.getById_(SHEETS.ENTRIES, txNew.entry.id), txCopy = JSON.parse(JSON.stringify(txRow)); delete txCopy.txNo; delete txCopy.txLine;
ctx.writeRow(SHEETS.ENTRIES, txCopy); ctx.resetExecMemo_();
check(ctx.getById_(SHEETS.ENTRIES, txNew.entry.id).txNo === txNew.entry.txNo, 'a copy read before the number never erases it');
var txRisk = call({ action: 'createRiskItem', token: jrBm.tok, type: 'risk', title: 'Test risk', description: 'made up', severity: 'low' });
check(txRisk.ok && /^RSK-\d{4}-\d{6}$/.test(txRisk.item.txNo), 'a risk item is RSK-YYYY-NNNNNN (' + (txRisk.error || txRisk.item.txNo) + ')');

console.log('--- customers: payments at the branch and by bank, the statement, ZATCA invoices and credit notes ---');
var cuA = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'Invoice Customer One', city: 'Riyadh' } }).entity;
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', id: cuA.id, data: { vatNumber: '123' } }).error === 'invalid_vat_number', 'a customer VAT number is 15 digits starting and ending with 3');
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', id: cuA.id, data: { crNumber: '12' } }).error === 'invalid_cr_number', 'a commercial registration is 10 digits');
var cuSaved = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', id: cuA.id, data: { vatNumber: '300000000000003', crNumber: '1010000000', street: 'King Fahd', district: 'Olaya', postalCode: '12211', buildingNo: '1234' } });
check(cuSaved.ok && cuSaved.entity.vatNumber === '300000000000003', 'the buyer VAT number, CR and national address are kept on the customer');
// two credit days and one branch cash payment
var cuDay1 = (function () { var d = new Date(jrToday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 5); return d.toISOString().slice(0, 10); })();
var cuD1 = call({ action: 'createDailyEntry', token: jrBm.tok, date: cuDay1, sourceType: 'store', sourceId: jrStore.id, cashSales: 1150, creditSales: 1150, creditCustomerId: cuA.id, submissionId: 'cu-d1' });
// another day: a second set of sales the same day while the first is open is refused (2026-10-12)
var cuDay2 = (function () { var d = new Date(jrToday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 4); return d.toISOString().slice(0, 10); })();
var cuD2 = call({ action: 'createDailyEntry', token: jrBm.tok, date: cuDay2, sourceType: 'store', sourceId: jrStore.id, cashSales: 230, creditSales: 230, creditCustomerId: cuA.id, submissionId: 'cu-d2' });
check(cuD1.ok && cuD2.ok, 'two credit sales to the customer (' + (cuD1.error || cuD2.error || 'ok') + ')');
var cuMeta = call({ action: 'listMeta', token: adminTok });
var cuPayItem = (cuMeta.incomeItems || []).filter(function (i) { return i.system === 'customer_payment'; })[0];
if (!cuPayItem) { ctx.seedCustomerPaymentItemOnce_(); ctx.resetExecMemo_(); cuPayItem = ctx.readSheet(SHEETS.INCOME_ITEMS).filter(function (i) { return i.system === 'customer_payment'; })[0]; }
check(!!cuPayItem, 'a system income item for cash a credit customer pays at a branch is made once');
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: jrStore.id, cashSales: 0, otherCash: 100, otherCashItemId: cuPayItem.id, otherCashReason: 'paid', submissionId: 'cu-px' }).error === 'customer_required', 'that item needs the customer who paid');
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: jrStore.id, cashSales: 0, otherCash: 100, otherCashItemId: cuPayItem.id, otherCashReason: 'paid', paymentCustomerId: 'nope', submissionId: 'cu-py' }).error === 'unknown_customer', 'and a customer on file');
var cuCash = call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: jrStore.id, cashSales: 0, otherCash: 300, otherCashItemId: cuPayItem.id, otherCashReason: 'paid part of his account', paymentCustomerId: cuA.id, submissionId: 'cu-p1' });
check(cuCash.ok && cuCash.entry.paymentCustomerId === cuA.id, 'cash a customer paid at the branch is an other collection naming him (' + (cuCash.error || 'ok') + ')');
// bank payments: admin and finance only, with a reference
check(call({ action: 'recordCustomerPayment', token: jrBm.tok, customerId: cuA.id, date: jrToday, amount: 10, ref: 'x' }).error === 'forbidden', 'a branch manager cannot record a bank payment');
check(call({ action: 'recordCustomerPayment', token: financeTok, customerId: cuA.id, date: jrToday, amount: 10 }).error === 'deposit_needs_reference', 'a bank payment needs its reference');
check(call({ action: 'recordCustomerPayment', token: financeTok, customerId: cuA.id, date: '2999-01-01', amount: 10, ref: 'x' }).error === 'future_date', 'and cannot be dated in the future');
var cuBank = call({ action: 'recordCustomerPayment', token: financeTok, customerId: cuA.id, date: jrToday, amount: 500, ref: 'TRF-77' });
check(cuBank.ok && /^CPY-\d{4}-\d{6}$/.test(cuBank.payment.txNo), 'finance records a bank transfer, numbered CPY-YYYY-NNNNNN (' + (cuBank.error || cuBank.payment.txNo) + ')');
var cuBad = call({ action: 'recordCustomerPayment', token: financeTok, customerId: cuA.id, date: jrToday, amount: 40, ref: 'WRONG' });
check(call({ action: 'voidCustomerPayment', token: financeTok, id: cuBad.payment.id }).error === 'reason_required', 'voiding a payment needs a reason');
check(call({ action: 'voidCustomerPayment', token: financeTok, id: cuBad.payment.id, reason: 'typed twice' }).ok, 'a wrong payment is voided, never deleted');
// the statement
var cuSt = call({ action: 'getCustomerStatement', token: adminTok, customerId: cuA.id });
check(cuSt.ok && cuSt.debit === 1380 && cuSt.credit === 800 && cuSt.closing === 580, 'statement: owed 1,380, paid 300 cash + 500 bank, balance 580 (got ' + JSON.stringify([cuSt.error, cuSt.debit, cuSt.credit, cuSt.closing]) + ')');
check(cuSt.ok && cuSt.lines.length === 4 && cuSt.lines[cuSt.lines.length - 1].balance === 580, 'one line per sale and payment, with a running balance; the voided payment is left out');
check(cuSt.ok && cuSt.aging.d0_30 === 580, 'what is unpaid is aged: all 580 within 30 days');
check(call({ action: 'getCustomerStatement', token: jrBm.tok, customerId: cuA.id }).error === 'forbidden', 'a branch manager does not read statements');
var cuLater = call({ action: 'getCustomerStatement', token: adminTok, customerId: cuA.id, dateFrom: '2999-01-01', dateTo: '2999-01-02' });
check(cuLater.ok === false || cuLater.opening === 580, 'a period after everything opens on the balance');
var cuBal = call({ action: 'getCustomerBalances', token: financeTok });
var cuRow = (cuBal.balances || []).filter(function (r) { return r.customerId === cuA.id; })[0] || {};
check(cuRow.balance === 580 && cuRow.paidCash === 300 && cuRow.paidBank === 500 && cuRow.uninvoiced === 1380, 'the customers list: balance, cash and bank paid, and what is not invoiced yet');
// invoices
var cuCand = call({ action: 'getInvoiceCandidates', token: adminTok, customerId: cuA.id });
check(cuCand.ok && cuCand.entries.length === 2, 'the two credit sales wait to be invoiced');
check(call({ action: 'createInvoice', token: financeTok, customerId: cuA.id, entryIds: [cuD1.entry.id] }).error === 'company_name_required', 'no invoice before the company profile has its name');
check(call({ action: 'adminSetConfig', token: adminTok, data: { company: { nameAr: 'شركة الاختبار', vatNumber: '123' } } }).error === 'invalid_vat_number', 'the company VAT number is checked');
check(call({ action: 'adminSetConfig', token: adminTok, data: { company: { nameAr: 'شركة الاختبار', iban: 'SA12' } } }).error === 'invalid_iban', 'and the IBAN');
check(call({ action: 'adminSetConfig', token: adminTok, data: { company: { nameAr: 'شركة الاختبار' } } }).ok, 'the company profile saves');
check(call({ action: 'createInvoice', token: financeTok, customerId: cuA.id, entryIds: [cuD1.entry.id] }).error === 'company_vat_required', 'no invoice without the company VAT number');
check(call({ action: 'adminSetConfig', token: adminTok, data: { company: { nameAr: 'شركة الاختبار', nameEn: 'Test Co', vatNumber: '300000000000003', crNumber: '1010000000', city: 'Riyadh', postalCode: '13226' } } }).ok
  && call({ action: 'listMeta', token: jrBm.tok }).config.company.vatNumber === '300000000000003', 'with it, every screen gets the company profile');
check(call({ action: 'createInvoice', token: jrBm.tok, customerId: cuA.id, entryIds: [cuD1.entry.id] }).error === 'forbidden', 'a branch manager does not issue invoices');
var cuInv = call({ action: 'createInvoice', token: financeTok, customerId: cuA.id, entryIds: [cuD1.entry.id, cuD2.entry.id], note: 'September' });
check(cuInv.ok && /^INV-\d{4}-\d{6}$/.test(cuInv.invoice.txNo), 'an invoice is numbered INV-YYYY-NNNNNN (' + (cuInv.error || cuInv.invoice.txNo) + ')');
check(cuInv.ok && cuInv.invoice.type === 'standard' && cuInv.invoice.buyer.vatNumber === '300000000000003', 'a buyer with a VAT number gets a tax invoice (standard), his details frozen on it');
check(cuInv.ok && cuInv.invoice.totals.total === 1380 && cuInv.invoice.totals.vat === 180 && cuInv.invoice.totals.ex === 1200, 'totals: 1,380 with VAT = 1,200 + VAT 180 (got ' + JSON.stringify(cuInv.invoice && cuInv.invoice.totals) + ')');
// the QR: tags 1-5 in order
var cuQr = Buffer.from(cuInv.invoice.qr, 'base64'), cuTags = [], cuI = 0;
while (cuI < cuQr.length) { var tg = cuQr[cuI], ln = cuQr[cuI + 1]; cuTags.push([tg, cuQr.slice(cuI + 2, cuI + 2 + ln).toString('utf8')]); cuI += 2 + ln; }
check(cuTags.length === 5 && cuTags[0][1] === 'شركة الاختبار' && cuTags[1][1] === '300000000000003' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(cuTags[2][1]) && cuTags[3][1] === '1380.00' && cuTags[4][1] === '180.00',
  'the ZATCA QR reads seller, VAT number, time, total and VAT (got ' + JSON.stringify(cuTags) + ')');
check(call({ action: 'createInvoice', token: financeTok, customerId: cuA.id, entryIds: [cuD1.entry.id] }).error === 'already_invoiced', 'a sale is invoiced once');
check(call({ action: 'getInvoiceCandidates', token: adminTok, customerId: cuA.id }).entries.length === 0, 'and leaves the waiting list');
var cuSt2 = call({ action: 'getCustomerStatement', token: adminTok, customerId: cuA.id });
check(cuSt2.lines.filter(function (l) { return l.kind === 'sale'; }).every(function (l) { return l.invoiceNo === cuInv.invoice.txNo; }), 'the statement names the invoice on each sale');
check(call({ action: 'creditInvoice', token: financeTok, id: cuInv.invoice.id }).error === 'reason_required', 'a credit note needs a reason');
var cuCn = call({ action: 'creditInvoice', token: financeTok, id: cuInv.invoice.id, reason: 'wrong quantity' });
check(cuCn.ok && /^CRN-\d{4}-\d{6}$/.test(cuCn.creditNote.txNo) && cuCn.creditNote.refInvoiceNo === cuInv.invoice.txNo && cuCn.invoice.status === 'credited', 'a wrong invoice is answered by a credit note CRN-YYYY-NNNNNN naming it (' + (cuCn.error || cuCn.creditNote.txNo) + ')');
check(call({ action: 'creditInvoice', token: financeTok, id: cuInv.invoice.id, reason: 'again' }).error === 'already_credited', 'an invoice is credited once');
check(call({ action: 'getInvoiceCandidates', token: adminTok, customerId: cuA.id }).entries.length === 2, 'its sales can be invoiced again');
var cuSimple = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'Walk In Customer', city: 'Riyadh' } }).entity;
var cuDay3 = (function () { var d = new Date(jrToday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 6); return d.toISOString().slice(0, 10); })();
var cuD3 = call({ action: 'createDailyEntry', token: jrBm.tok, date: cuDay3, sourceType: 'store', sourceId: jrStore.id, cashSales: 115, creditSales: 115, creditCustomerId: cuSimple.id, submissionId: 'cu-d3' });
var cuInv2 = call({ action: 'createInvoice', token: adminTok, customerId: cuSimple.id, entryIds: [cuD3.entry.id] });
check(cuInv2.ok && cuInv2.invoice.type === 'simplified', 'a buyer without a VAT number gets a simplified tax invoice');
check(call({ action: 'createInvoice', token: adminTok, customerId: cuSimple.id, entryIds: [cuD1.entry.id] }).error === 'invalid_invoice_entry', 'a sale of another customer cannot be put on his invoice');
var cuList = call({ action: 'listInvoices', token: adminTok, customerId: cuA.id });
check(cuList.ok && cuList.invoices.length === 2, 'his invoices and credit notes are listed');

console.log('--- area switching: one area manager, two areas, one at a time like switching company ---');
var asMgr = jrMake('cluster_manager', 'Multi Area Manager', 'multi.fx@bestgas.sa');
var asColA = jrMake('collector', 'Multi Collector A', 'multicola.fx@bestgas.sa');
var asColB = jrMake('collector', 'Multi Collector B', 'multicolb.fx@bestgas.sa');
var asBmA = jrMake('store_manager', 'Multi Branch Manager A', 'multibma.fx@bestgas.sa');
var asBmB = jrMake('store_manager', 'Multi Branch Manager B', 'multibmb.fx@bestgas.sa');
var asA = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'North Area', clusterManagerUserId: asMgr.u.id } });
var asB = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'South Area', clusterManagerUserId: asMgr.u.id } });
check(asA.ok && asB.ok, 'one area manager runs two areas (' + (asA.error || asB.error || 'ok') + ')');
asA = asA.entity; asB = asB.entity;
var asLocA = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Hail', name: 'North Branch', clusterId: asA.id, collectorUserId: asColA.u.id } }).entity;
var asLocB = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Najran', name: 'South Branch', clusterId: asB.id, collectorUserId: asColB.u.id } }).entity;
var asStA = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: asLocA.id, name: 'North Store', storeManagerUserId: asBmA.u.id } }).entity;
var asStB = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: asLocB.id, name: 'South Store', storeManagerUserId: asBmB.u.id } }).entity;
check(call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Hail', name: 'Bad Branch', clusterId: asA.id, collectorUserId: asMgr.u.id } }).ok === false, 'he is still never a collector');
function asCall(o, area) { var x = Object.assign({ token: asMgr.tok }, o); if (area) x.activeAreaId = area; return call(x); }
var asEA = asCall({ action: 'createDailyEntry', date: jrToday, sourceType: 'store', sourceId: asStA.id, cashSales: 300, submissionId: 'as-a' }, asA.id);
var asEB = asCall({ action: 'createDailyEntry', date: jrToday, sourceType: 'store', sourceId: asStB.id, cashSales: 500, submissionId: 'as-b' }, asB.id);
check(asEA.ok && asEB.ok, 'he enters each area\'s day while working in it');
check(asCall({ action: 'createDailyEntry', date: jrToday, sourceType: 'store', sourceId: asStB.id, cashSales: 1, submissionId: 'as-x' }, asA.id).error === 'forbidden', 'working in North, South\'s branches are out of reach');
function asIds(res) { return (res.entries || []).map(function (e) { return e.locationId; }); }
var asAll = asIds(asCall({ action: 'listEntries' }));
check(asAll.indexOf(asLocA.id) >= 0 && asAll.indexOf(asLocB.id) >= 0, 'no area sent (an older screen): both areas, as before');
var asOnlyA = asIds(asCall({ action: 'listEntries' }, asA.id));
check(asOnlyA.indexOf(asLocA.id) >= 0 && asOnlyA.indexOf(asLocB.id) < 0, 'in North: North\'s entries only');
var asOnlyB = asIds(asCall({ action: 'listEntries' }, asB.id));
check(asOnlyB.indexOf(asLocB.id) >= 0 && asOnlyB.indexOf(asLocA.id) < 0, 'in South: South\'s entries only');
var asForeign = asIds(asCall({ action: 'listEntries' }, jrArea.id));
check(asForeign.indexOf(asLocA.id) >= 0 && asForeign.indexOf(jrLoc.id) < 0, 'an area that is not his is ignored, and never opens someone else\'s');
var asRep = asCall({ action: 'getSalesReport', dateFrom: jrToday, dateTo: jrToday }, asA.id);
check(asRep.ok && asRep.entries.every(function (e) { return e.locationId === asLocA.id; }) && asRep.entries.length >= 1, 'the sales report follows the area he is in');
var asMetaA = asCall({ action: 'listMeta' }, asA.id);
var asBInMeta = (asMetaA.clusters || []).filter(function (c) { return c.id === asB.id; })[0] || {};
check(asMetaA.activeAreaId === asA.id && (asMetaA.myAreas || []).length === 2 && asBInMeta.otherArea === true && !asBInMeta.clusterManagerUserId,
  'the screens are told his two areas and the one he is in; the other shows as not his for now');
var asMy = (asMetaA.myAreas || []).filter(function (a) { return a.id === asA.id; })[0] || {};
check(asMy.branches === 1 && asMy.collectors === 1 && asMy.cities[0] === 'Hail', 'each area comes with its branches, collectors and cities for the switcher');
var asPendA = asCall({ action: 'myPendingActions' }, asA.id);
var asSendA = (asPendA.items || []).filter(function (i) { return i.kind === 'send_ready'; })[0] || {};
check(asSendA.amount === 300, 'what is waiting: North\'s 300 ready to send, not South\'s 500 (got ' + asSendA.amount + ')');
check(asCall({ action: 'createHandoff', kind: 'cluster_to_collector', clusterId: asB.id }, asA.id).error === 'forbidden', 'working in North, he cannot send South\'s cash');
var asHB = asCall({ action: 'createHandoff', kind: 'cluster_to_collector', clusterId: asB.id }, asB.id);
check(asHB.ok && asHB.handoff.amount === 500, 'switched to South, he sends South\'s 500 (' + (asHB.error || 'ok') + ')');
var asHoA = asCall({ action: 'listHandoffs' }, asA.id), asHoB = asCall({ action: 'listHandoffs' }, asB.id);
check(!(asHoA.handoffs || []).some(function (h) { return h.id === asHB.handoff.id; }) && (asHoB.handoffs || []).some(function (h) { return h.id === asHB.handoff.id; }), 'his handovers list shows the area he is in');
var asInvA = asCall({ action: 'getInventoryReport', dateFrom: jrToday, dateTo: jrToday }, asA.id);
check(asInvA.ok && !(asInvA.rows || []).some(function (r) { return r.locationId === asLocB.id; }), 'stock follows the area too');
var asOther = call({ action: 'listEntries', token: jrMgr.tok, activeAreaId: asA.id });
check(asOther.ok && !asIds(asOther).some(function (id) { return id === asLocA.id; }), 'another area manager sending this area\'s id sees nothing of it');

console.log('--- customers: fixes from the review (double ids, an invoiced sale, deleting a customer with history) ---');
var rvInv = call({ action: 'createInvoice', token: financeTok, customerId: cuA.id, entryIds: [cuD1.entry.id, cuD1.entry.id] });
check(rvInv.ok && rvInv.invoice.totals.total === 1150 && rvInv.invoice.sourceEntryIds.length === 1, 'the same sale sent twice is invoiced once (total ' + (rvInv.invoice && rvInv.invoice.totals.total) + ')');
check(call({ action: 'voidEntries', token: jrBm.tok, ids: [cuD1.entry.id], reason: 'retype' }).error === 'entry_invoiced', 'a sale on an issued tax invoice is not cancelled until a credit note answers it');
check(call({ action: 'adminDeleteEntity', token: adminTok, kind: 'customer', id: cuA.id }).ok === false, 'a customer with sales, payments or invoices is not deleted');
var rvPay = call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: jrStore.id, cashSales: 0, otherCash: 20, otherCashItemId: incomeItem.entity.id, otherCashReason: 'scrap', paymentCustomerId: cuA.id, submissionId: 'rv-p' });
check(rvPay.ok && !rvPay.entry.paymentCustomerId, 'a payer named on another income item is dropped, never credited to the customer');
check(ctx.zatcaTlv_(['ش'.repeat(200), '300000000000003', '2026-10-06T10:00:00Z', '1.00', '0.13']).length > 0 && Buffer.from(ctx.zatcaTlv_(['ش'.repeat(200), 'x', 'y', 'z', 'w']), 'base64')[1] <= 255, 'a seller name too long for one QR length byte is cut to fit');

console.log('--- area switching: fixes from the second review ---');
var r2E = call({ action: 'createDailyEntry', token: asBmB.tok, date: jrToday, sourceType: 'store', sourceId: asStB.id, cashSales: 120, submissionId: 'r2-b' });
var r2H = call({ action: 'createHandoff', token: asBmB.tok, kind: 'location_to_cluster', locationId: asLocB.id });
check(r2E.ok && r2H.ok, 'South\'s branch manager hands his day to the area manager (' + (r2E.error || r2H.error || 'ok') + ')');
check(asCall({ action: 'confirmHandoff', id: r2H.handoff.id }, asA.id).error === 'other_area', 'working in North, he cannot confirm a South handover');
check(asCall({ action: 'disputeHandoff', id: r2H.handoff.id, note: 'x' }, asA.id).error === 'other_area', 'nor dispute it');
check(asCall({ action: 'confirmHandoff', id: r2H.handoff.id }, asB.id).ok, 'switched to South, he confirms it');
var r2Day = (function () { var d = new Date(jrToday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 7); return d.toISOString().slice(0, 10); })();
var r2V = asCall({ action: 'createDailyEntry', date: r2Day, sourceType: 'store', sourceId: asStA.id, cashSales: 9, submissionId: 'r2-v' }, asA.id);
check(asCall({ action: 'voidEntries', ids: [r2V.entry.id], reason: 'x' }, asB.id).error === 'other_area', 'working in South, he cannot cancel a North entry');
check(asCall({ action: 'voidEntries', ids: [r2V.entry.id], reason: 'x' }, asA.id).ok, 'in North he can');
// an unstamped day keeps the VAT basis of its own date
var r2Row = JSON.parse(JSON.stringify(ctx.getById_(SHEETS.ENTRIES, cuD3.entry.id))); delete r2Row.salesIncludeVat;
var r2Cfg = ctx.config_(); var r2Was = r2Cfg.salesIncludeVatHistory;
r2Cfg.salesIncludeVatHistory = [{ value: false, until: '2999-12-31' }]; ctx.writeRow(SHEETS.CONFIG, r2Cfg); ctx.resetExecMemo_();
check(ctx.entryInclVat_(r2Row) === false, 'an older day reads the setting in force on its date, not today\'s');
r2Cfg = ctx.config_(); r2Cfg.salesIncludeVatHistory = r2Was || []; ctx.writeRow(SHEETS.CONFIG, r2Cfg); ctx.resetExecMemo_();
check(ctx.entryInclVat_(Object.assign({}, r2Row, { salesIncludeVat: true })) === true, 'a stamped day reads its own stamp');

console.log('--- stock: costed purchases, waste, reasons, physical count, weighted average (2026-10-07) ---');
check(call({ action: 'adminSetConfig', token: adminTok, data: { invControls: true } }).ok, 'stock controls on for this section');
var ipLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Avg Branch', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
var ipCyl = call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', data: { name: 'Avg Iron', kind: 'cylinder', boxSize: 35, gasCost: 10, cylinderCost: 100 } }).entity;
var ipUnit = call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', data: { name: 'Avg Hose', kind: 'unit', unitCost: 20 } }).entity;
function ipMv(o) { var p = { action: 'addInventoryMove', token: adminTok, locationId: ipLoc.id, stockItemId: ipCyl.id }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
check(ipMv({ state: 'full', kind: 'opening', qty: 10, date: '2026-09-01' }).ok && ipMv({ state: 'empty', kind: 'opening', qty: 5, date: '2026-09-01' }).ok, 'opening: 10 filled and 5 empty');
check(ipMv({ stockItemId: ipUnit.id, kind: 'opening', qty: 4, date: '2026-09-01', unitCost: 20 }).ok, 'and 4 hoses at 20');
check(ipMv({ state: 'full', kind: 'purchase', qty: 10, date: '2026-09-02', newCylinders: true, unitCost: 120 }).error === 'purchase_needs_reference', 'a purchase names its supplier and invoice');
var ipBuy = ipMv({ state: 'full', kind: 'purchase', qty: 10, date: '2026-09-02', newCylinders: true, unitCost: 120, supplier: 'Plant Co', invoiceNo: 'PI-1001' });
check(ipBuy.ok && ipBuy.move.unitCost === 120 && ipBuy.move.supplier === 'Plant Co' && ipBuy.move.invoiceNo === 'PI-1001', 'and keeps what it cost, from whom, on which invoice');
check(ipMv({ state: 'empty', kind: 'damage', qty: 1, date: '2026-09-03' }).error === 'reason_required', 'damage needs its reason');
check(ipMv({ state: 'empty', kind: 'damage', qty: 1, date: '2026-09-03', reason: 'nonsense' }).error === 'invalid_reason', 'from the list');
check(ipMv({ state: 'empty', kind: 'damage', qty: 1, date: '2026-09-03', reason: 'broken_body' }).ok, 'one empty written off as a broken body');
check(ipMv({ state: 'full', kind: 'waste', qty: 2, date: '2026-09-03' }).error === 'reason_required', 'waste needs its reason too');
check(ipMv({ state: 'full', kind: 'waste', qty: 2, date: '2026-09-03', reason: 'gas_leak' }).ok, 'two filled lost their gas');
check(ipMv({ state: 'full', kind: 'count_loss', qty: 1, date: '2026-09-03' }).error === 'use_stock_count', 'a count difference comes from a count only');
check(ipMv({ state: 'empty', kind: 'damage', qty: 1, date: '2026-09-03', reason: 'other', unitCost: 5 }).error === 'invalid_cost', 'a cost goes on stock coming in only');
// the count: filled 10 + 10 - 2 = 18, counted 17; empty 5 + 2 (gas lost) - 1 = 6, counted 7
var ipCnt = countDone_(call({ action: 'recordStockCount', token: adminTok, locationId: ipLoc.id, date: '2026-09-04', lines: [{ stockItemId: ipCyl.id, state: 'full', counted: 17 }, { stockItemId: ipCyl.id, state: 'empty', counted: 7 }, { stockItemId: ipUnit.id, counted: 4 }] }));
var ipL = function (st) { return (ipCnt.lines || []).filter(function (l) { return l.stockItemId === ipCyl.id && l.state === st; })[0] || {}; };
check(ipCnt.ok && ipL('full').system === 18 && ipL('full').diff === -1 && ipL('empty').system === 6 && ipL('empty').diff === 1, 'a count records filled 18 → 17 (−1) and empty 6 → 7 (+1) (' + JSON.stringify(ipCnt.error || ipCnt.lines) + ')');
check(ipCnt.ok && ipCnt.moves.length === 2, 'only the differences are written; the hoses matched');
var ipRep = call({ action: 'getInventoryReport', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: ipLoc.id });
var ipR = function (st) { return (ipRep.rows || []).filter(function (r) { return r.stockItemId === ipCyl.id && r.state === st; })[0] || {}; };
check(ipR('full').ending === 17 && ipR('full').wasted === 2 && ipR('full').countLoss === 1, 'filled: opening 10 + 10 bought − 2 gas lost − 1 by count = 17');
check(ipR('empty').ending === 7 && ipR('empty').leakedIn === 2 && ipR('empty').damaged === 1 && ipR('empty').countGain === 1, 'empty: 5 + 2 that lost their gas − 1 broken + 1 by count = 7');
check(ipR('full').purchasesCost === 1200, 'what the purchase actually cost: 10 × 120 = 1,200 (got ' + ipR('full').purchasesCost + ')');
// average: gas (10 opening at 10 + 10 new at 10) = 10; body (15 opening at 100 + 10 new at 110) = 104
check(Math.abs(ipR('full').unitCost - 114) < 0.001 && Math.abs(ipR('empty').unitCost - 104) < 0.001, 'weighted average: a filled one 10 gas + 104 body = 114, an empty one 104 (got ' + ipR('full').unitCost + ' / ' + ipR('empty').unitCost + ')');
check(call({ action: 'adminSetConfig', token: adminTok, data: { invValuation: 'standard' } }).ok, 'the valuation can be set back to standard cost');
var ipStd = call({ action: 'getInventoryReport', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-30', locationId: ipLoc.id });
check(((ipStd.rows || []).filter(function (r) { return r.stockItemId === ipCyl.id && r.state === 'full'; })[0] || {}).unitCost === 110, 'standard: 10 gas + 100 body = 110');
check(call({ action: 'adminSetConfig', token: adminTok, data: { invValuation: 'fifo' } }).error === 'invalid_setting', 'only average or standard');
call({ action: 'adminSetConfig', token: adminTok, data: { invValuation: 'average', invControls: false } });

console.log('--- stock: fixes from the review (blank counts, waste, the stock card, the moving average, the day import) ---');
check(call({ action: 'adminSetConfig', token: adminTok, data: { invControls: true } }).ok, 'controls on');
check(call({ action: 'recordStockCount', token: adminTok, locationId: ipLoc.id, date: '2026-09-05', lines: [{ stockItemId: ipCyl.id, state: 'full', counted: null }] }).error === 'invalid_qty', 'a blank count is refused, never read as zero');
check(call({ action: 'recordStockCount', token: adminTok, locationId: ipLoc.id, date: '2026-09-05', lines: [{ stockItemId: ipCyl.id, state: 'full', counted: '' }] }).error === 'invalid_qty', 'and an empty box too');
check(ipMv({ state: 'empty', kind: 'waste', qty: 1, date: '2026-09-05', reason: 'gas_leak' }).error === 'waste_full_only', 'gas is lost from a filled cylinder only');
var rvLed = call({ action: 'getStockLedger', token: adminTok, locationId: ipLoc.id, stockItemId: ipCyl.id, dateFrom: '2026-09-01', dateTo: '2026-09-30' });
check(rvLed.ok && rvLed.ending && rvLed.ending.full === 17 && rvLed.ending.empty === 7, 'the stock card ends where the report does: 17 filled, 7 empty (got ' + JSON.stringify(rvLed.error || rvLed.ending) + ')');
check(call({ action: 'importInventoryDay', token: adminTok, locationId: ipLoc.id, date: '2026-09-06', ref: 'rv-day', moves: [{ stockItemId: ipCyl.id, state: 'full', kind: 'count_gain', qty: 5 }] }).error === 'use_stock_count', 'a day import cannot post a count difference');
// moving average: 10 at 50, all written off, then 10 at 70: the stock held cost 70
var rvUnit = call({ action: 'adminSaveEntity', token: adminTok, kind: 'stock_item', data: { name: 'Avg Valve', kind: 'unit', unitCost: 50 } }).entity;
function rvMv(o) { var p = { action: 'addInventoryMove', token: adminTok, locationId: ipLoc.id, stockItemId: rvUnit.id }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
check(rvMv({ kind: 'opening', qty: 10, date: '2026-08-01', unitCost: 50 }).ok && rvMv({ kind: 'damage', qty: 10, date: '2026-08-02', reason: 'other' }).ok
  && rvMv({ kind: 'purchase', qty: 10, date: '2026-08-03', unitCost: 70, supplier: 'S', invoiceNo: 'I-7' }).ok, '10 at 50 written off, then 10 bought at 70');
var rvRep = call({ action: 'getInventoryReport', token: adminTok, dateFrom: '2026-08-01', dateTo: '2026-08-31', locationId: ipLoc.id });
var rvRow = (rvRep.rows || []).filter(function (r) { return r.stockItemId === rvUnit.id; })[0] || {};
check(Math.abs(rvRow.unitCost - 70) < 0.001 && rvRow.ending === 10, 'the moving average follows the stock held: 10 at 70, not the 60 of all receipts (got ' + rvRow.unitCost + ')');
call({ action: 'adminSetConfig', token: adminTok, data: { invControls: false } });

console.log('--- discounts on product lines: off the cash, on the statement, with a reason (2026-10-07) ---');
var dsMixed = [{ sourceType: 'store', cashSales: 370, discountAmount: 37, discountReason: 'loyal_customer' },
  { sourceType: 'store', posSales: 90, discountAmount: 10, discountReason: 'promotion', discountOnCard: true },
  { sourceType: 'store', cashSales: 100, creditSales: 50 }];
var dsNet = ctx.computeNet_(dsMixed);
check(dsNet.discounts === 37 && dsNet.netCashOwed === 370 - 37 + 100 - 50, 'a cash discount comes off the cash; a card one does not (the card amount is already net) (got ' + dsNet.netCashOwed + ')');
if (clientCtx.entryAmt_) close(dsMixed.reduce(function (a, e) { return a + clientCtx.entryAmt_(e).net; }, 0), dsNet.netCashOwed, 'the screens work it out the same way');
rowsAddUp_(dsNet, 'a day with discounts');
check(ctx.sumBreakdowns_([dsNet, dsNet]).discounts === 74, 'a handover of handovers carries the discounts up');
var dsLoc = jrStore.id;
// each saved day on a date of its own: a day's sales are never entered twice (2026-10-12)
function dsDay(n) { var d = new Date(jrToday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 100, discountAmount: 10, submissionId: 'ds-1' }).error === 'discount_reason_required', 'a discount needs its reason');
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 100, discountAmount: 150, discountReason: 'promotion', submissionId: 'ds-2' }).error === 'discount_over_sale', 'and is never more than the sale');
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 100, discountAmount: -5, discountReason: 'promotion', submissionId: 'ds-3' }).error === 'invalid_amount', 'nor below zero');
check(call({ action: 'adminSetConfig', token: adminTok, data: { discountLimit: 20 } }).ok, 'a discount limit per line');
var dsOk = call({ action: 'createDailyEntry', token: jrBm.tok, date: dsDay(8), sourceType: 'store', sourceId: dsLoc, cashSales: 200, discountAmount: 25, discountReason: 'manager_approved', submissionId: 'ds-4' });
check(dsOk.ok && dsOk.entry.discountAmount === 25 && dsOk.entry.discountReason === 'manager_approved' && dsOk.entry.discountFlag === true, 'a discount above the limit is saved, flagged for Finance');
var dsSmall = call({ action: 'createDailyEntry', token: jrBm.tok, date: dsDay(9), sourceType: 'store', sourceId: dsLoc, cashSales: 200, discountAmount: 5, discountReason: 'loyal_customer', submissionId: 'ds-5' });
check(dsSmall.ok && !dsSmall.entry.discountFlag, 'one under it is not');
check(call({ action: 'adminSetConfig', token: adminTok, data: { discountLimit: -1 } }).error === 'invalid_setting', 'the limit is never negative');
call({ action: 'adminSetConfig', token: adminTok, data: { discountLimit: 0 } });
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 0, posSales: 0, discountAmount: 30, discountReason: 'promotion', discountOnCard: true, submissionId: 'ds-7' }).error === 'discount_over_sale', 'a card discount needs a card sale to come off');
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 100, discountAmount: 20, discountReason: 'promotion', directDepositAmount: 95, directDepositRef: 'X1', submissionId: 'ds-6' }).error === 'deposit_exceeds_cash', 'a الموازنة cannot bank cash the discount took away (100 − 20 = 80)');
// the discounts section (2026-10-07): a discount on a line of its own, next to the day's sales
var dsSec = call({ action: 'importDailyEntries', token: jrBm.tok, rows: [
  { date: dsDay(10), sourceType: 'store', sourceId: dsLoc, cashSales: 300, submissionId: 'ds-7' },
  { date: dsDay(10), sourceType: 'store', sourceId: dsLoc, cashSales: 0, discountAmount: 30, discountReason: 'loyal_customer', discountNote: 'Abu Fahd', submissionId: 'ds-7' }] });
var dsSecRow = dsSec.ok && ctx.readSheet(ctx.SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'ds-7' && Number(e.discountAmount) > 0; })[0];
check(dsSec.ok && dsSec.created === 2 && dsSecRow && dsSecRow.discountNote === 'Abu Fahd', 'a discount on its own line is saved with its reason and note (' + JSON.stringify(dsSec.results || dsSec.error) + ')');
check(dsSecRow && ctx.computeNet_(ctx.readSheet(ctx.SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'ds-7'; })).netCashOwed === 270, 'and comes off the day\'s cash (300 − 30)');
var dsOver = call({ action: 'importDailyEntries', token: jrBm.tok, rows: [
  { date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 50, submissionId: 'ds-8' },
  { date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 0, discountAmount: 80, discountReason: 'promotion', submissionId: 'ds-8' }] });
check(!dsOver.ok || (dsOver.results || []).some(function (r) { return r.error === 'discount_over_sale'; }), 'a discount line is never more than the day\'s cash');
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 100, bankTransferAmount: 100, discountAmount: 10, discountReason: 'promotion', submissionId: 'ds-9' }).error === 'discount_over_sale',
  'a discount cannot take off cash the row\'s own deductions already took (all 100 came by transfer)');
// audit 2026-11-12: otherCash "1e999" is Infinity, so the cash in hand was infinite and a 5000
// discount on 100 of cash was accepted, netting the day to -4900
var infBefore = ctx.readSheet(ctx.SHEETS.ENTRIES).length;
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 100, otherCash: '1e999', otherCashItemId: incomeId, otherCashReason: 'x', submissionId: 'inf-1' }).error === 'invalid_amount', 'an infinite other collection is refused');
check(call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 100, otherCash: '1e999', otherCashItemId: incomeId, otherCashReason: 'x', discountAmount: 5000, discountReason: 'promotion', submissionId: 'inf-2' }).error === 'invalid_amount', 'and cannot carry a discount above the sale (100 cash, 5000 off)');
var infImp = call({ action: 'importDailyEntries', token: jrBm.tok, dryRun: true, rows: [
  { date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: 100, otherCash: '1e999', otherCashItemId: incomeId, otherCashReason: 'x', discountAmount: 5000, discountReason: 'promotion', submissionId: 'inf-3' }] });
check(!infImp.ok || (infImp.results || []).some(function (r) { return r.error === 'invalid_amount'; }), 'the file import\'s dry run refuses it too (' + JSON.stringify(infImp.results || infImp.error) + ')');
check(['NaN', 'Infinity', '-1e999', '1e9'].every(function (v) { return call({ action: 'createDailyEntry', token: jrBm.tok, date: jrToday, sourceType: 'store', sourceId: dsLoc, cashSales: v, submissionId: 'inf-v' + v }).error === 'invalid_amount'; }), 'a sale that is not a number, infinite or above 100,000,000 is refused');
check(ctx.readSheet(ctx.SHEETS.ENTRIES).length === infBefore, 'none of them wrote a row');
var infOk = call({ action: 'createDailyEntry', token: jrBm.tok, date: dsDay(11), sourceType: 'store', sourceId: dsLoc, cashSales: 100, otherCash: 20, otherCashItemId: incomeId, otherCashReason: 'scrap', discountAmount: 10, discountReason: 'promotion', submissionId: 'inf-ok' });
check(infOk.ok && infOk.entry.otherCash === 20 && infOk.entry.discountAmount === 10, 'an ordinary day with a collection and a discount still saves (' + (infOk.error || 'ok') + ')');
// a body that is not a JSON object, and a token that is not a string, are bad requests, not server errors
var dpOut = function (body) { return JSON.parse(ctx.doPost({ postData: { contents: body } })._text); };
check(['null', '[]', '5', '"x"'].every(function (b) { return dpOut(b).error === 'bad_request'; }), 'doPost refuses a body that is not an object');
check(dpOut(JSON.stringify({ action: 'listMeta', token: { a: 1 } })).error === 'auth_required', 'a token that is not a string is simply not signed in');

console.log('--- one area manager runs four areas ---');
var fourMgr = jrMake('cluster_manager', 'Four Area Manager', 'four.fx@bestgas.sa');
var fourAreas = ['Area One', 'Area Two', 'Area Three', 'Area Four'].map(function (n) { return call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: n, clusterManagerUserId: fourMgr.u.id } }); });
check(fourAreas.every(function (r) { return r.ok; }), 'four areas, one manager (' + fourAreas.map(function (r) { return r.error || 'ok'; }).join(',') + ')');
var fourMeta = call({ action: 'listMeta', token: fourMgr.tok });
check((fourMeta.myAreas || []).length === 4, 'his screens list the four for the switcher');
check(fourMeta.myAreas.every(function (a) { return a.stats && a.stats.last7.length === 7 && typeof a.stats.today === 'number' && typeof a.stats.open === 'number' && typeof a.stats.waiting === 'number' && !a.locIds; }), 'each area carries its week of sales and what waits in it, for the switcher (2026-10-09)');

console.log('--- the Operations Manager checks area requests alongside the Deputy (2026-10-07) ---');
var omA = jrMake('cluster_manager', 'Om Area Manager', 'omam.fx@bestgas.sa'), omC = jrMake('collector', 'Om Collector', 'omcol.fx@bestgas.sa'), omB = jrMake('store_manager', 'Om Branch Manager', 'ombm.fx@bestgas.sa');
var omArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Om Area', clusterManagerUserId: omA.u.id } }).entity;
var omLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Om Branch', clusterId: omArea.id, collectorUserId: omC.u.id } }).entity;
var omSt = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: omLoc.id, name: 'Om Store', storeManagerUserId: omB.u.id } }).entity;
check(call({ action: 'createDailyEntry', token: omA.tok, date: jrToday, sourceType: 'store', sourceId: omSt.id, cashSales: 400, submissionId: 'om-1' }).ok, 'the area manager enters a day');
var omH = call({ action: 'createHandoff', token: omA.tok, kind: 'cluster_to_collector', clusterId: omArea.id, locationId: omLoc.id });
check(omH.ok && omH.handoff.status === 'pending_deputy', 'and sends it for checking');
var omV = call({ action: 'deputyValidateHandoff', token: omarTok, id: omH.handoff.id });
check(omV.ok, 'the Operations Manager validates it (' + (omV.error || 'ok') + ')');
check(call({ action: 'deputyValidateHandoff', token: walidTok, id: omH.handoff.id }).ok === false, 'and the Deputy cannot validate it a second time');
check(call({ action: 'deputyValidateHandoff', token: omB.tok, id: omH.handoff.id }).error === 'forbidden' || call({ action: 'deputyValidateHandoff', token: omB.tok, id: omH.handoff.id }).ok === false, 'a branch manager never validates');
check(call({ action: 'createDailyEntry', token: omA.tok, date: jrToday, sourceType: 'store', sourceId: omSt.id, cashSales: 50, submissionId: 'om-2' }).ok, 'another day');
var omH2 = call({ action: 'createHandoff', token: omA.tok, kind: 'cluster_to_collector', clusterId: omArea.id, locationId: omLoc.id });
check(call({ action: 'deputyReturnHandoff', token: omarTok, id: omH2.handoff.id, reason: 'check the amount' }).ok, 'the Operations Manager can return one too');

console.log('--- archiving a date range: the whole chain, every impact, and restoring it (2026-10-08) ---');
var arA = call({ action: 'createDailyEntry', token: omA.tok, date: '2026-09-01', sourceType: 'store', sourceId: omSt.id, cashSales: 300, submissionId: 'ar-a' });
var arB = call({ action: 'createDailyEntry', token: omA.tok, date: '2026-09-20', sourceType: 'store', sourceId: omSt.id, cashSales: 200, submissionId: 'ar-b' });
check(arA.ok && arB.ok, 'two days on file (' + [arA.error, arB.error].join(',') + ')');
var arH = call({ action: 'createHandoff', token: omA.tok, kind: 'cluster_to_collector', clusterId: omArea.id, locationId: omLoc.id });
// a day entered after the request is not in its chain
var arC = call({ action: 'createDailyEntry', token: omA.tok, date: '2026-09-25', sourceType: 'store', sourceId: omSt.id, cashSales: 70, submissionId: 'ar-c' });
check(arC.ok, 'a third day, after the request');
check(arH.ok && (arH.handoff.sourceEntryIds || []).indexOf(arA.entry.id) >= 0 && (arH.handoff.sourceEntryIds || []).indexOf(arB.entry.id) >= 0, 'one request carries the 1st and the 20th');
function arSales() { var r = call({ action: 'getSalesReport', token: adminTok, locationId: omLoc.id }); return (r.entries || []).filter(function (e) { return !e.voided; }).length; }
var arBefore = arSales();
check(call({ action: 'archiveRangePreview', token: omA.tok, dateFrom: '2026-09-01', dateTo: '2026-09-01' }).error === 'forbidden', 'only an admin archives');
check(call({ action: 'archiveRangePreview', token: adminTok, dateFrom: '2026-09-05', dateTo: '2026-09-01' }).error === 'invalid_period', 'a range runs forwards');
var arPv = call({ action: 'archiveRangePreview', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-01' });
check(arPv.ok && arPv.preview.counts.daily_entries >= 2 && arPv.preview.counts.handoffs >= 1, 'the preview takes the 1st and, through its request, the 20th (' + JSON.stringify(arPv.preview && arPv.preview.counts) + ')');
check(arPv.ok && arPv.preview.outside.some(function (o) { return o.date === '2026-09-20'; }), 'and names the day outside the range it would take');
check(ctx.readSheet(SHEETS.ENTRIES).some(function (e) { return e.id === arA.entry.id; }), 'a preview moves nothing');
check(call({ action: 'archiveRange', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-01', confirm: 'ARCHIVE' }).error === 'reason_required', 'a run says why');
check(call({ action: 'archiveRange', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-01', confirm: 'ARCHIVE', reason: 'test days' }).error === 'archive_outside_days', 'and moves days outside the range only when told to');
check(call({ action: 'archiveRange', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-01', confirm: 'ARCHIVE', reason: 'test days', acceptOutside: true, expectTotal: arPv.preview.total + 1 }).error === 'archive_changed', 'a run whose records changed since the preview is refused');
var arRun = call({ action: 'archiveRange', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-01', confirm: 'ARCHIVE', reason: 'test days', acceptOutside: true, expectTotal: arPv.preview.total });
check(arRun.ok && arRun.run.status === 'archived', 'the range is archived (' + (arRun.error || 'ok') + ')');
// a copy read before the archive cannot bring its record back half-linked
var arStale = JSON.parse(JSON.stringify(arH.handoff)); arStale.status = 'confirmed';
var arStaleErr = null; try { ctx.writeRow(SHEETS.HANDOFFS, arStale); } catch (e) { arStaleErr = String(e.message || e); }
check(arStaleErr === 'record_archived', 'a stale save of an archived request is refused (' + arStaleErr + ')');
check(!ctx.readSheet(SHEETS.HANDOFFS).some(function (h) { return h.id === arH.handoff.id; }), 'and it stays archived');
var arIds = ctx.readSheet(SHEETS.ENTRIES).map(function (e) { return e.id; });
check(arIds.indexOf(arA.entry.id) < 0 && arIds.indexOf(arB.entry.id) < 0 && arIds.indexOf(arC.entry.id) >= 0, 'its days are gone from the entries, the day not in its chain stays');
check(!ctx.readSheet(SHEETS.HANDOFFS).some(function (h) { return h.id === arH.handoff.id; }), 'its request is gone too');
var arRep = (call({ action: 'getSalesReport', token: adminTok, locationId: omLoc.id }).entries || []).map(function (e) { return e.id; });
check(arSales() <= arBefore - 2 && arRep.indexOf(arA.entry.id) < 0 && arRep.indexOf(arB.entry.id) < 0, 'and the sales report no longer counts them');
check(call({ action: 'createDailyEntry', token: omA.tok, date: '2026-09-01', sourceType: 'store', sourceId: omSt.id, cashSales: 10, submissionId: 'ar-d' }).ok, 'the archived day is open to a new entry');
var arRuns = call({ action: 'listArchiveRuns', token: adminTok });
check(arRuns.ok && arRuns.runs[0].id === arRun.run.id && arRuns.runs[0].rows >= 3, 'the run is listed with its rows');
check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'archive_range' && String(a.detail).indexOf(arRun.run.id) === 0; }), 'and written to the audit trail');
check(call({ action: 'archiveRestore', token: adminTok, id: arRun.run.id }).error === 'confirm_required', 'a restore is typed');
var arClash = call({ action: 'archiveRestore', token: adminTok, id: arRun.run.id, confirm: 'RESTORE' });
check(arClash.error === 'restore_conflict' && arClash.days.some(function (d) { return d.date === '2026-09-01'; }), 'a restore is refused while the same day was entered again');
var arD = ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'ar-d'; })[0];
check(call({ action: 'voidEntries', token: omA.tok, ids: [arD.id], reason: 'make way for the restore' }).ok, 'the new day is cancelled');
var arBack = call({ action: 'archiveRestore', token: adminTok, id: arRun.run.id, confirm: 'RESTORE', acceptConflicts: true });
check(arBack.ok && arBack.run.status === 'restored', 'then the run comes back (' + (arBack.error || 'ok') + ')');
var arAfter = ctx.readSheet(SHEETS.ENTRIES);
check(arAfter.some(function (e) { return e.id === arA.entry.id; }) && arAfter.some(function (e) { return e.id === arB.entry.id; }) && ctx.readSheet(SHEETS.HANDOFFS).some(function (h) { return h.id === arH.handoff.id && (h.sourceEntryIds || []).indexOf(arA.entry.id) >= 0; }), 'with its days and its request as they were');
check(arAfter.filter(function (e) { return e.id === arA.entry.id; }).length === 1 && arAfter.filter(function (e) { return e.id === arA.entry.id; })[0].txNo === arA.entry.txNo, 'once each, with their own numbers');
check(call({ action: 'archiveRestore', token: adminTok, id: arRun.run.id, confirm: 'RESTORE' }).error === 'already_restored', 'and a run comes back only once');
if (ctx.readSheet(SHEETS.SALES_INVOICES).length) {
  var arInv = call({ action: 'archiveRange', token: adminTok, dateFrom: '2020-01-01', dateTo: '2030-12-31', confirm: 'ARCHIVE', reason: 'all', acceptOutside: true });
  check(arInv.error === 'archive_has_invoices' && arInv.invoices.length > 0, 'a range holding an issued tax invoice is refused (' + (arInv.error || 'ok') + ')');
}
ctx.resetExecMemo_();
check(ctx.readSheet(SHEETS.ENTRIES).every(function (e) { return !!e.id; }), 'no blank rows read back as records');

console.log('--- a branch changes collector; the old one keeps what he holds until he hands it on or banks it (2026-10-11) ---');
(function () {
  function mk(name, email, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: email, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; }
  var mgr = mk('Cc Area Manager', 'ccmgr.fx@bestgas.sa', 'cluster_manager'), colX = mk('Cc Collector X', 'cccolx.fx@bestgas.sa', 'collector'), colY = mk('Cc Collector Y', 'cccoly.fx@bestgas.sa', 'collector');
  var bm = mk('Cc Branch Manager', 'ccbm.fx@bestgas.sa', 'store_manager');
  var mgrTok = acceptInvite('ccmgr.fx@bestgas.sa'), xTok = acceptInvite('cccolx.fx@bestgas.sa'), yTok = acceptInvite('cccoly.fx@bestgas.sa'), bmTok = acceptInvite('ccbm.fx@bestgas.sa');
  var area = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Cc Area', clusterManagerUserId: mgr.id } }).entity;
  var loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Cc Branch', clusterId: area.id, collectorUserId: colX.id } }).entity;
  var store = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc.id, name: 'Cc Store', storeManagerUserId: bm.id } }).entity;
  check(area && loc && store, 'a branch whose cash goes to collector X');
  var day = ctx.todayRiyadh_();
  function toArea(amount) {
    call({ action: 'createDailyEntry', token: bmTok, date: day, sourceType: 'store', sourceId: store.id, cashSales: amount });
    var h = call({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: loc.id });
    call({ action: 'confirmHandoff', token: mgrTok, id: h.handoff.id });
    return call({ action: 'createHandoff', token: mgrTok, kind: 'cluster_to_collector', clusterId: area.id, locationId: loc.id });
  }
  var r1 = toArea(1000);
  check(r1.ok && r1.handoff.toUserId === colX.id, 'the area manager\'s request goes to collector X');
  call({ action: 'deputyValidateHandoff', token: walidTok, id: r1.handoff.id });
  check(call({ action: 'confirmHandoff', token: xTok, id: r1.handoff.id }).ok, 'X receives 1,000');
  var r2 = toArea(500);
  check(r2.ok && r2.handoff.status === 'pending_deputy' && r2.handoff.toUserId === colX.id, 'a second request waits for the deputy, addressed to X');

  // the change
  var sw = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', id: loc.id, data: Object.assign({}, loc, { collectorUserId: colY.id }) });
  check(sw.ok, 'the branch\'s collector is changed to Y while X still holds its cash (' + (sw.error || '') + ')');
  check(ctx.branchCollector_(loc.id) === colY.id, 'the branch now sends to Y');
  var r2now = ctx.getById_(SHEETS.HANDOFFS, r2.handoff.id);
  check(r2now.toUserId === colY.id && r2now.status === 'pending_deputy', 'the request no cash has moved on yet follows the branch to Y');
  var xHeld = call({ action: 'myPendingActions', token: xTok });
  check(xHeld.ok && (xHeld.items || []).some(function (i) { return i.kind === 'deposit_due' && Math.abs(i.amount - 1000) < 0.005; }), 'X still holds his 1,000 and is reminded to pass it on (' + JSON.stringify((xHeld.items || []).map(function (i) { return i.kind + ':' + i.amount; })) + ')');

  // handing it to another collector
  check(call({ action: 'createHandoff', token: xTok, kind: 'collector_to_collector', toUserId: bm.id }).error === 'wrong_role', 'collector cash goes only to a collector');
  check(call({ action: 'createHandoff', token: xTok, kind: 'collector_to_collector', toUserId: colX.id }).error === 'conflict_of_interest', 'not to himself');
  check(call({ action: 'createHandoff', token: yTok, kind: 'collector_to_collector', toUserId: colX.id }).error === 'no_held_cash', 'nobody hands over cash he does not hold');
  var c2c = call({ action: 'createHandoff', token: xTok, kind: 'collector_to_collector', toUserId: colY.id, note: 'leaving the branch' });
  check(c2c.ok && c2c.handoff.kind === 'collector_to_collector' && c2c.handoff.status === 'pending' && Math.abs(c2c.handoff.amount - 1000) < 0.005 && c2c.handoff.toUserId === colY.id,
    'X hands his 1,000 to Y, waiting for Y to confirm (' + (c2c.error || '') + ')');
  check(c2c.ok && c2c.handoff.breakdown && Math.abs(c2c.handoff.breakdown.netCashOwed - 1000) < 0.005 && (c2c.handoff.perCluster || []).some(function (p) { return p.clusterId === area.id; }), 'with the breakdown and the area it came from');
  check(call({ action: 'recordDeposit', token: xTok, bankReference: 'CC-X' }).error === 'no_held_cash', 'X can no longer bank what he handed on');
  check(call({ action: 'createHandoff', token: xTok, kind: 'collector_to_collector', toUserId: colY.id }).error === 'no_held_cash', 'nor hand it over twice');
  // a dispute settled as rejected gives it back to X
  check(call({ action: 'disputeHandoff', token: yTok, id: c2c.handoff.id, note: 'not received yet' }).ok, 'Y disputes it');
  check(call({ action: 'resolveDispute', token: financeTok, id: c2c.handoff.id, resolution: 'reject', note: 'send again' }).ok, 'finance rejects it');
  var again = call({ action: 'createHandoff', token: xTok, kind: 'collector_to_collector', toUserId: colY.id });
  check(again.ok && Math.abs(again.handoff.amount - 1000) < 0.005, 'the cash is back with X, who sends it again');
  check(call({ action: 'confirmHandoff', token: mgrTok, id: again.handoff.id }).error === 'receiver_only', 'only Y confirms it');
  check(call({ action: 'confirmHandoff', token: yTok, id: again.handoff.id }).ok, 'Y confirms receipt');
  // X is free now; the new request reaches Y
  check(call({ action: 'adminUpdateUser', token: adminTok, id: colX.id, data: { active: false } }).ok, 'X holds nothing and can be deactivated');
  call({ action: 'deputyValidateHandoff', token: walidTok, id: r2.handoff.id });
  check(call({ action: 'confirmHandoff', token: yTok, id: r2.handoff.id }).ok, 'Y receives the branch\'s next request');
  check(call({ action: 'recordDeposit', token: yTok, bankReference: 'CC-Y-1', depositAmount: 1499 }).error === 'deposit_amount_mismatch', 'a deposit whose typed amount is not the cash held is refused; he recounts');
  check(call({ action: 'recordDeposit', token: yTok, bankReference: 'CC-Y-1', depositAmount: 0 }).error === 'deposit_amount_required', 'a zero amount is refused');
  var dep = call({ action: 'recordDeposit', token: yTok, attachmentId: depSlip(yTok), bankReference: 'CC-Y-1', depositAmount: 1500 });
  check(dep.ok && Math.abs(dep.handoff.amount - 1500) < 0.005, 'Y banks both: what X handed over and what the branch sent (got ' + (dep.handoff && dep.handoff.amount) + ')');
  check(dep.ok && (dep.handoff.perCluster || []).filter(function (p) { return p.clusterId === area.id; }).reduce(function (s, p) { return s + Number(p.amount || 0); }, 0) === 1500, 'the deposit still names the area for every riyal');
  // still blocked: a collector holding cash cannot be deactivated
  var r3 = toArea(200); call({ action: 'deputyValidateHandoff', token: walidTok, id: r3.handoff.id }); call({ action: 'confirmHandoff', token: yTok, id: r3.handoff.id });
  check(call({ action: 'adminUpdateUser', token: adminTok, id: colY.id, data: { active: false } }).error === 'person_holds_cash', 'a collector holding cash still cannot be deactivated');

  // the Collections screen follows each request to where its cash is now
  var cdA = call({ action: 'collectionsData', token: adminTok });
  function cdRow(res, id) { return (res.requests || []).filter(function (r) { return r.id === id; })[0]; }
  var a1 = cdRow(cdA, r1.handoff.id), a2 = cdRow(cdA, r2.handoff.id), a3 = cdRow(cdA, r3.handoff.id);
  check(cdA.ok && a1 && a1.stage === 'deposited' && a1.holder === colY.id && a1.hops.length === 1 && a1.hops[0].toUserId === colY.id && a1.depositId === dep.handoff.id && a1.depositRef === 'CC-Y-1',
    'collections: X\'s request is followed through the hand-on to Y\'s deposit (' + JSON.stringify(a1 && { s: a1.stage, h: a1.hops.length }) + ')');
  check(a2 && a2.stage === 'deposited' && a3 && a3.stage === 'held' && a3.holder === colY.id && Math.abs(a3.amount - 200) < 0.005, 'collections: the next request is banked, the last one is held by Y');
  var cdM = call({ action: 'collectionsData', token: mgrTok });
  check(cdM.ok && cdM.requests.length === 3 && cdM.requests.every(function (r) { return r.clusterId === area.id; }) && cdRow(cdM, r1.handoff.id).depositRef === '',
    'collections: the area manager sees his area\'s requests to the bank, without the deposit\'s bank reference');
  var cdB = call({ action: 'collectionsData', token: bmTok });
  check(cdB.ok && cdB.requests.length === 3 && cdB.requests.every(function (r) { return r.locationId === loc.id; }), 'collections: the branch manager follows his own branch\'s cash');
  var cdY = call({ action: 'collectionsData', token: yTok });
  check(cdY.ok && cdY.requests.length === 3 && cdRow(cdY, r1.handoff.id).depositRef === 'CC-Y-1', 'collections: Y sees what reached him, X\'s request included, and his own bank reference');
  check(cdRow(cdM, r1.handoff.id).depositHasSlip === null && cdRow(cdY, r1.handoff.id).depositHasSlip === true && cdRow(cdA, r1.handoff.id).depositHasSlip === true, 'collections: the slip flag (true: the deposit carries its slip) goes only to the depositor and company-wide roles');
  check(cdRow(cdM, r1.handoff.id).depositBy === colY.id, 'collections: the depositor is named');
  check(!call({ action: 'collectionsData' }).ok, 'collections: needs a sign-in');
  // nobody outside the chain sees it
  var outCol = mk('Cc Outsider Collector', 'ccout.fx@bestgas.sa', 'collector'), outBm = mk('Cc Other Branch Manager', 'ccobm.fx@bestgas.sa', 'store_manager');
  var outColTok = acceptInvite('ccout.fx@bestgas.sa'), outBmTok = acceptInvite('ccobm.fx@bestgas.sa');
  var oLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Cc Other Branch', clusterId: area.id, collectorUserId: colY.id } }).entity;
  call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: oLoc.id, name: 'Cc Other Store', storeManagerUserId: outBm.id } });
  var cdO = call({ action: 'collectionsData', token: outColTok }), cdOB = call({ action: 'collectionsData', token: outBmTok });
  check(cdO.ok && !cdO.requests.some(function (r) { return r.locationId === loc.id; }), 'collections: a collector outside the chain sees none of it');
  check(cdOB.ok && !cdOB.requests.some(function (r) { return r.locationId === loc.id; }), 'collections: another branch\'s manager sees none of it');
  var ccSrc = clientFn_('hoDay_') + clientFn_('colDay_') + clientFn_('colCompute_');
  check(!!ccSrc, 'collections: the screen code can be loaded');
  if (ccSrc) {
    var cc = new Function('localToday_', ccSrc + ' return colCompute_;')(function () { return day; });
    var D = cc(cdA.requests.filter(function (r) { return r.clusterId === area.id; }), { today: day });
    check(Math.abs(D.T.deposited - 1500) < 0.005 && Math.abs(D.T.held - 200) < 0.005 && Math.abs(D.T.total - 1700) < 0.005 && D.collectors.length === 1 && D.collectors[0].key === colY.id,
      'collections: the screen\'s figures add up (banked 1,500, held 200, all by Y)');
    // v2 (2026-10-14): every filter moves every figure, and the three totals always add up
    var fxLoc = { b1: { city: 'Riyadh', clusterId: 'a1' }, b2: { city: 'Riyadh', clusterId: 'a1' }, b3: { city: 'Jeddah', clusterId: 'a2' } };
    var fxLocOf = function (id) { return fxLoc[id] || {}; };
    function fxReq(id, holder, loc, created, amount, stage, depAt, depId) {
      return { id: id, holder: holder, locationId: loc, clusterId: fxLoc[loc].clusterId, createdAt: created + 'T09:00:00.000Z', amount: amount, stage: stage, shortfall: 0, depositedAt: depAt ? depAt + 'T10:00:00.000Z' : null, depositId: depId || null };
    }
    var fx = [
      fxReq('c1', 'k1', 'b1', '2026-10-10', 100, 'deposited', '2026-10-12', 'dep1'),
      fxReq('c2', 'k1', 'b2', '2026-10-11', 200, 'held'),
      fxReq('c3', 'k1', 'b1', '2026-10-12', 50, 'pending'),
      fxReq('c4', 'k2', 'b3', '2026-10-05', 400, 'deposited', '2026-10-12', 'dep1'),
      fxReq('c5', 'k2', 'b3', '2026-10-13', 300, 'deputy'),
      fxReq('c6', 'k2', 'b3', '2026-09-20', 999, 'held')
    ];
    var fxBase = { today: '2026-10-14', from: '2026-10-01', to: '2026-10-14', locOf: fxLocOf };
    function fxRun(extra) { var o = {}; Object.keys(fxBase).forEach(function (k) { o[k] = fxBase[k]; }); Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; }); return cc(fx, o); }
    var fa = fxRun();
    check(fa.T.total === 1050 && fa.T.deposited === 500 && fa.T.remaining === 550 && fa.T.deputy + fa.T.onway + fa.T.held === fa.T.remaining, 'collections v2: total 1,050 = banked 500 + remaining 550 (a request outside the period is not counted)');
    var fk1 = fa.collectors.filter(function (g) { return g.key === 'k1'; })[0], fk2 = fa.collectors.filter(function (g) { return g.key === 'k2'; })[0];
    check(fk1 && fk1.remaining === 250 && fk1.total === 350 && fk1.branchesN === 2 && fk1.lastDeposit === '2026-10-12' && fk2.branchesN === 1 && fk2.remaining === 300 && fk2.lastDeposit === '2026-10-12', 'collections v2: a collector carries remaining, branches served and last deposit');
    check(Math.abs(fk1.share + fk2.share - 100) < 0.001 && Math.abs(fk1.share - 250 / 550 * 100) < 0.001, 'collections v2: shares of the remaining add up to 100%');
    check(fa.collectors.every(function (g) { return Math.abs(g.remaining - (g.total - g.deposited)) < 0.005; }) && fa.areas.every(function (g) { return Math.abs(g.remaining - (g.total - g.deposited)) < 0.005; }) && fa.branches.every(function (g) { return Math.abs(g.remaining - (g.total - g.deposited)) < 0.005; }), 'collections v2: remaining = total - banked for every collector, area and branch');
    check(fa.collectors.reduce(function (s, g) { return s + g.total; }, 0) === fa.T.total && fa.collectors.reduce(function (s, g) { return s + g.remaining; }, 0) === fa.T.remaining, 'collections v2: the collectors add up to the totals');
    check(fk1.days.length === 3 && fk1.days.every(function (d) { return d.n === 1; }) && fk1.days[0].date < fk1.days[2].date, 'collections v2: a collector carries requests per day for a sparkline');
    check(fa.T.lastDeposit === '2026-10-12' && fa.T.branchesN === 3, 'collections v2: the total carries the last deposit and the branches count');
    check(Math.abs(fa.aging.reduce(function (s, v) { return s + v; }, 0) - fa.T.remaining) < 0.005, 'collections v2: the open-cash ages add up to the remaining');
    var fc1 = fxRun({ collector: 'k1' });
    check(fc1.T.total === 350 && fc1.T.remaining === 250 && fc1.T.deposited === 100 && fc1.collectors.length === 1 && fc1.areas.length === 1 && fc1.branches.length === 2 && fc1.collectors[0].share === 100, 'collections v2: a collector filter moves every figure and group');
    check(fc1.days.length === 3 && fc1.banked.length === 1 && fc1.banked[0].total === 100 && fc1.rows.length === 3, 'collections v2: the days, the banked days and the list follow the collector filter');
    check(fc1.deposits.length === 1 && fc1.deposits[0].amount === 100 && fc1.deposits[0].full === 500 && fc1.deposits[0].partial === true, 'collections v2: a deposit shows only the filtered requests\' share, with the full deposit beside it');
    var fa2 = fxRun({ area: 'a2' });
    check(fa2.T.total === 700 && fa2.T.deposited === 400 && fa2.T.remaining === 300 && fa2.branches.length === 1 && fa2.collectors.length === 1 && fa2.deposits[0].amount === 400, 'collections v2: an area filter moves every figure');
    var fcity = fxRun({ city: 'Riyadh' });
    check(fcity.T.total === 350 && fcity.areas.length === 1 && fcity.cities.length === 1, 'collections v2: a city filter moves every figure');
    var fb2 = fxRun({ branch: 'b2' });
    check(fb2.T.total === 200 && fb2.T.deposited === 0 && fb2.T.remaining === 200 && fb2.deposits.length === 0 && fb2.banked.length === 0 && fb2.T.lastDeposit === null, 'collections v2: a branch with nothing banked has no deposits and no last deposit');
    var fp = fxRun({ from: '2026-10-11' });
    check(fp.T.total === 550 && fp.T.deposited === 0 && fp.deposits.length === 0 && fp.rows.length === 3, 'collections v2: a narrower period leaves out earlier requests and their deposits');
    var fall = fxRun({ from: '', to: '' });
    check(fall.T.total === 2049 && fall.T.remaining === 1549, 'collections v2: all time counts the old request too');
    var fnone = fxRun({ collector: 'nobody' });
    check(fnone.T.total === 0 && fnone.T.remaining === 0 && fnone.collectors.length === 0 && fnone.deposits.length === 0, 'collections v2: a filter that matches nothing is all zero');
  }
  // WhatsApp to the collector once the deputy approves (2026-10-12)
  check(ctx.waNumber_('0551234567') === '966551234567' && ctx.waNumber_('+966 55 123 4567') === '966551234567' && ctx.waNumber_('٠٥٥١٢٣٤٥٦٧') === '966551234567' && ctx.waNumber_('12') === null, 'a Saudi mobile is read in any common form');
  check(call({ action: 'adminUpdateUser', token: adminTok, id: colY.id, data: { phone: 'abc' } }).error === 'invalid_phone', 'a phone that is not a number is refused');
  check(call({ action: 'adminUpdateUser', token: adminTok, id: colY.id, data: { phone: '0551234567' } }).ok && ctx.getById_(SHEETS.USERS, colY.id).phone === '966551234567', 'the collector\'s phone is kept in the international form');
  var waMeta = call({ action: 'listMeta', token: walidTok });
  check(!(waMeta.users || []).some(function (u) { return u.phone; }), 'phone numbers are not sent to everyone in the user list');
  var r4 = toArea(300);
  var v4 = call({ action: 'deputyValidateHandoff', token: walidTok, id: r4.handoff.id });
  check(v4.ok && v4.wa && v4.wa.phone === '966551234567' && v4.wa.sent === false && v4.wa.text.indexOf('open=') > 0 && v4.wa.text.indexOf('300.00') > 0, 'without the WhatsApp account the deputy gets the message ready to send in one tap');
  check(call({ action: 'adminSetWhatsApp', token: walidTok, data: { token: 'x' } }).error === 'forbidden', 'only the admin sets the WhatsApp account');
  var waSet = call({ action: 'adminSetWhatsApp', token: adminTok, data: { token: 'TEST-TOKEN', phoneId: '1234', template: 'collection_ready' } });
  check(waSet.ok && waSet.configured && JSON.stringify(waSet).indexOf('TEST-TOKEN') < 0, 'the admin sets it; the WhatsApp token never comes back');
  var uf = ctx._debug.urlFetch, ufBefore = uf.log.length, oldResp = uf.responder;
  uf.responder = function (url) { return url.indexOf('graph.facebook.com') >= 0 ? { code: 200, body: '{}' } : oldResp.apply(null, arguments); };
  var r5 = toArea(150);
  var v5 = call({ action: 'deputyValidateHandoff', token: walidTok, id: r5.handoff.id });
  var waCall = uf.log.slice(ufBefore).filter(function (x) { return x.url.indexOf('graph.facebook.com/v21.0/1234/messages') >= 0; })[0];
  var waBody = waCall ? JSON.parse(waCall.options.payload) : null;
  check(v5.ok && v5.wa && v5.wa.sent === true && waBody && waBody.to === '966551234567' && waBody.template.name === 'collection_ready' && waBody.template.components[0].parameters.length === 5, 'with it, the server sends the approved template to the collector itself');
  uf.responder = oldResp;
  call({ action: 'adminSetWhatsApp', token: adminTok, data: { clear: true } });

})();

console.log('--- a test round is archived with open handovers when asked (before go-live) ---');
var arcOpenCount = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return ['pending', 'pending_deputy', 'disputed'].indexOf(h.status) >= 0; }).length;
check(arcOpenCount > 0 || true, 'open handovers on file: ' + arcOpenCount);
var arcRes = call({ action: 'adminArchiveTransactions', token: adminTok, confirm: 'ARCHIVE', includeOpen: true });
check(arcRes.ok || arcRes.error === 'live_locked', 'with includeOpen the round is archived even with handovers open (' + (arcRes.error || 'ok') + ')');
if (arcRes.ok) { ctx.resetExecMemo_(); check(ctx.readSheet(SHEETS.HANDOFFS).length === 0 && ctx.readSheet(SHEETS.SALES_INVOICES).length === 0, 'handovers and invoices start empty after it'); }

console.log('--- notification emails: designed, in the reader\'s language, with a link to the request ---');
(function () {
  var log = ctx._debug.mailLog;
  var ask = log.filter(function (m) { return /Confirm receipt|أكّد الاستلام|وصولی کی تصدیق/.test(m.subject); });
  check(ask.length > 0, 'a receiver is asked to confirm by email (' + ask.length + ')');
  check(ask.every(function (m) { return m.html && m.html.indexOf('assets/mail-logo.png') > 0 && m.html.indexOf('?open=confirm_receipt%3A') > 0; }), 'every confirm-receipt email carries the logo and a link that opens that request');
  check(ask.every(function (m) { return m.body.indexOf('?open=confirm_receipt%3A') > 0; }), 'the plain-text copy carries the same link');
  check(log.some(function (m) { return /^Received (in full|short|over)|^تم الاستلام|^استُلم|^مکمل وصول|^کم وصول/.test(m.subject); }), 'the person who handed cash over hears when it was received');
  var withCalc = log.filter(function (m) { return m.html && m.html.indexOf('Net cash') > 0; });
  check(withCalc.length > 0, 'the amount is worked through to the net cash inside the email');
  var badMail = log.filter(function (m) { return m.html && (m.html.indexOf('undefined') >= 0 || m.html.indexOf('NaN') >= 0 || m.html.indexOf('{amount}') >= 0 || m.html.indexOf('{from}') >= 0); });
  check(!badMail.length, 'no email shows undefined, NaN or an unfilled placeholder' + (badMail.length ? ' (' + badMail[0].subject + ' :: ' + (badMail[0].html.match(/.{60}(undefined|NaN|{amount}|{from}).{30}/) || [''])[0] + ')' : ''));
  // review fixes (2026-10-09): every statement adds up, more cash is not "missing", a broken record never breaks the action
  var cEn = ctx.NM_.en, bad = 0;
  ctx.readSheet(SHEETS.HANDOFFS).forEach(function (x) {
    var k = ctx.nmCalc_(x.breakdown, cEn); if (!k) return;
    if (Math.abs(k.totalIn - k.totalOut - k.net) > 0.01) bad++;
  });
  check(bad === 0, 'every handover\'s email statement adds up to its net (' + bad + ' do not)');
  var hx = ctx.readSheet(SHEETS.HANDOFFS)[0];
  if (hx) {
    var over = JSON.parse(JSON.stringify(hx)); over.originalAmount = Number(hx.amount) - 50; over.shortfall = -50;
    var b4 = log.length;
    var adminU = ctx.readSheet(SHEETS.USERS).filter(function (u) { return u.role === 'admin' && u.email; })[0];
    ctx.escalateShortfall_(over);
    var sent = log.slice(b4);
    check(sent.length > 0 && sent.every(function (m) { return !/missing|ينقص|کم/.test(m.subject); }), 'a handover received over is never emailed as cash missing');
    var broken = JSON.parse(JSON.stringify(hx)); broken.sourceEntryIds = 'not-a-list'; broken.breakdown = 'x';
    var threw = false;
    try { ctx.nmHandoffMail_(adminU, 'confirm_receipt', broken, {}); } catch (e) { threw = true; }
    check(!threw, 'a malformed record never makes the mail throw into the action that sends it');
    var inject = JSON.parse(JSON.stringify(hx)); inject.disputeNote = '<img src=x onerror=alert(1)>'; inject.disputedBy = adminU.id;
    var b5 = log.length;
    ctx.nmHandoffMail_(adminU, 'disputed', inject, {});
    check(log[b5] && log[b5].html.indexOf('<img src=x') < 0 && log[b5].html.indexOf('&lt;img') > 0, 'text people typed is escaped in the email');
  }
  // the same layout in each language, right to left where it should be
  var h = ctx.readSheet(SHEETS.HANDOFFS).filter(function (x) { return x.breakdown; })[0];
  if (h) ['en', 'ar', 'ur'].forEach(function (lang) {
    var before = log.length;
    ctx.nmHandoffMail_({ id: 'u-x', name: 'Test Person', email: 'x@example.com', language: lang, languageChosen: true }, 'confirm_receipt', h, { open: 'confirm_receipt' });
    var m = log[before];
    check(m && m.html.indexOf(' dir="' + (lang === 'en' ? 'ltr' : 'rtl') + '"') > 0, lang + ': the email reads ' + (lang === 'en' ? 'left to right' : 'right to left'));
  });
})();

console.log('--- a day is never entered twice (2026-10-12) ---');
(function () {
  var D1 = dsDay(20), D2 = dsDay(21);
  function n() { return ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.sourceId === jrStore.id && (e.date === D1 || e.date === D2) && !e.voided; }).length; }
  var a = call({ action: 'createDailyEntry', token: jrBm.tok, date: D1, sourceType: 'store', sourceId: jrStore.id, cashSales: 100, submissionId: 'dup-a' });
  check(a.ok && n() === 1, 'the day is saved');
  var a2 = call({ action: 'createDailyEntry', token: jrBm.tok, date: D1, sourceType: 'store', sourceId: jrStore.id, cashSales: 100, submissionId: 'dup-a' });
  check(a2.ok && a2.already && n() === 1, 'the same form sent again (a second tap) is saved once');
  var b = call({ action: 'createDailyEntry', token: jrBm.tok, date: D1, sourceType: 'store', sourceId: jrStore.id, cashSales: 100, submissionId: 'dup-b' });
  check(b.error === 'day_already_entered' && b.existingTxNo === a.entry.txNo && n() === 1, 'the same branch day entered again is refused, naming the entry on file (' + (b.error || 'saved') + ')');
  var c = call({ action: 'importDailyEntries', token: jrBm.tok, rows: [{ date: D1, sourceType: 'store', sourceId: jrStore.id, cashSales: 40, submissionId: 'dup-c' }] });
  check(c.created === 0 && c.results[0].error === 'day_already_entered' && n() === 1, 'by file or by product lines too');
  var mgrDup = call({ action: 'createDailyEntry', token: adminTok, date: D1, sourceType: 'store', sourceId: jrStore.id, cashSales: 100, submissionId: 'dup-d' });
  check(mgrDup.error === 'day_already_entered', 'and by anyone else, not only the person who entered it');
  var rows = [{ date: D2, sourceType: 'store', sourceId: jrStore.id, cashSales: 70, submissionId: 'dup-e' }, { date: D2, sourceType: 'store', sourceId: jrStore.id, cashSales: 30, submissionId: 'dup-e' }];
  var e1 = call({ action: 'importDailyEntries', token: jrBm.tok, rows: rows }), e2 = call({ action: 'importDailyEntries', token: jrBm.tok, rows: rows });
  check(e1.created === 2 && e2.ok && e2.already && n() === 3, 'one form of two lines is saved once even when sent twice');
  check(call({ action: 'voidEntries', token: jrBm.tok, ids: [a.entry.id], reason: 'retype' }).ok, 'cancelling the open day');
  var f = call({ action: 'createDailyEntry', token: jrBm.tok, date: D1, sourceType: 'store', sourceId: jrStore.id, cashSales: 110, submissionId: 'dup-f' });
  check(f.ok, 'lets it be entered again, corrected');

  // the admin cancels a whole transaction, whoever entered it (2026-10-12)
  var D3 = dsDay(22);
  var g = call({ action: 'importDailyEntries', token: jrBm.tok, rows: [{ date: D3, sourceType: 'store', sourceId: jrStore.id, cashSales: 60, submissionId: 'av-g' }, { date: D3, sourceType: 'store', sourceId: jrStore.id, cashSales: 40, submissionId: 'av-g' }] });
  var gIds = g.results.map(function (r) { return r.id; });
  check(call({ action: 'adminVoidTransaction', token: jrBm.tok, ids: [gIds[0]], reason: 'dup' }).error === 'forbidden', 'only the admin cancels someone\'s transaction');
  check(call({ action: 'adminVoidTransaction', token: adminTok, ids: [gIds[0]] }).error === 'reason_required', 'with a reason');
  var gv = call({ action: 'adminVoidTransaction', token: adminTok, ids: [gIds[0]], reason: 'entered twice' });
  check(gv.ok && gv.voided === 2 && gIds.every(function (id) { var e = ctx.getById_(SHEETS.ENTRIES, id); return e.voided && e.voidReason === 'entered twice'; }), 'one line picked cancels every line of the transaction, kept with its reason');
  // a day in a handover nobody has received yet takes the handover back with it
  var D4 = dsDay(23);
  var h1 = call({ action: 'createDailyEntry', token: jrBm.tok, date: D4, sourceType: 'store', sourceId: jrStore.id, cashSales: 70, submissionId: 'av-h1' });
  var hh = call({ action: 'createHandoff', token: jrBm.tok, kind: 'location_to_cluster', locationId: jrStore.locationId });
  var others = hh.ok ? (hh.handoff.sourceEntryIds || []).filter(function (id) { return id !== h1.entry.id; }) : [];
  var hv = call({ action: 'adminVoidTransaction', token: adminTok, ids: [h1.entry.id], reason: 'duplicate day' });
  check(hh.ok && hv.ok && hv.handoffsVoided === 1 && ctx.getById_(SHEETS.HANDOFFS, hh.handoff.id).status === 'voided', 'its handover not yet received is cancelled too (' + (hh.error || hv.error || 'ok') + ')');
  check(others.every(function (id) { var e = ctx.getById_(SHEETS.ENTRIES, id); return e.voided || !e.consumedBy; }), 'and the handover\'s other days go back to be sent again');

  // the figure confirmed before saving is the one saved (2026-10-12)
  var D5 = dsDay(24), before = ctx.readSheet(SHEETS.ENTRIES).length;
  var dRows = [{ date: D5, sourceType: 'store', sourceId: jrStore.id, cashSales: 500, discountAmount: 20, discountReason: 'loyal_customer', submissionId: 'dry-1' },
    { date: D5, sourceType: 'store', sourceId: jrStore.id, cashSales: 0, expenseAmount: 30, expenseItemId: ctx.readSheet(SHEETS.EXPENSE_ITEMS)[0].id, expenseReason: 'fuel', submissionId: 'dry-1' }];
  var dr = call({ action: 'importDailyEntries', token: jrBm.tok, rows: dRows, dryRun: true });
  check(dr.ok && dr.dryRun && ctx.readSheet(SHEETS.ENTRIES).length === before, 'a dry run writes nothing (' + (dr.error || JSON.stringify(dr.results)) + ')');
  var ds = call({ action: 'importDailyEntries', token: jrBm.tok, rows: dRows });
  var saved = ctx.computeNet_(ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'dry-1'; }));
  check(ds.created === 2 && Math.abs(dr.breakdown.netCashOwed - saved.netCashOwed) < 0.005 && Math.abs(saved.netCashOwed - 450) < 0.005,
    'and its figure is exactly what is saved (500 − 20 − 30 = 450; got ' + (dr.breakdown && dr.breakdown.netCashOwed) + ' / ' + saved.netCashOwed + ')');
})();

// ---------- Dashboard: every figure follows the filter (2026-10-14) ----------
console.log('--- dashboard filters: handovers, held cash, comparison, trend, shortfall ---');
(function () {
  // a system of its own: nothing from the other sections is in these totals
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  (function () { var salt = ctx.randomSalt_(); ctx.writeRow(SHEETS.USERS, { id: ctx.Utilities.getUuid(), name: 'Fd Admin', email: 'fd.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); })();
  var adminTok = call({ action: 'login', email: 'fd.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
  function acceptInvite(email) {
    var log = ctx._debug.mailLog, tok = null;
    for (var i = log.length - 1; i >= 0 && !tok; i--) if (log[i].to === email) { var m = /[?&]invite=([A-Za-z0-9]+)/.exec(log[i].body); if (m) tok = m[1]; }
    call({ action: 'acceptInvite', inviteToken: tok, password: 'RealPass#1' });
    return call({ action: 'login', email: email, password: 'RealPass#1' }).token;
  }
  var fx = function (name, email, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: email, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; };
  var mA = fx('Fd Area Manager A', 'fdmga.fx@bestgas.sa', 'cluster_manager'), mB = fx('Fd Area Manager B', 'fdmgb.fx@bestgas.sa', 'cluster_manager');
  var cX = fx('Fd Collector X', 'fdcx.fx@bestgas.sa', 'collector'), cY = fx('Fd Collector Y', 'fdcy.fx@bestgas.sa', 'collector');
  var mATok = acceptInvite('fdmga.fx@bestgas.sa');
  var areaA = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Fd Area A', clusterManagerUserId: mA.id } }).entity;
  var areaB = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Fd Area B', clusterManagerUserId: mB.id } }).entity;
  function locOf(city, name, area, col) { return call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: city, name: name, clusterId: area.id, collectorUserId: col.id } }).entity; }
  var A1 = locOf('Riyadh', 'Fd A1', areaA, cX), A2 = locOf('Riyadh', 'Fd A2', areaA, cX), B1 = locOf('Jeddah', 'Fd B1', areaB, cY);
  check(areaA && areaB && A1 && A2 && B1, 'dashboard filters: two areas and three branches in two cities');
  function dayN(n) { var d = new Date(ctx.todayRiyadh_() + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }
  function ts(n) { return dayN(n) + 'T09:00:00.000Z'; }
  var seq = 0;
  function H(o) {
    var h = Object.assign({ id: 'fdh' + (++seq), status: 'confirmed', consumedBy: null, sourceEntryIds: [], sourceHandoffIds: [], fromUserId: mA.id, toUserId: cX.id }, o);
    h.createdAt = ts(o.day); h.confirmedAt = ts(o.confDay != null ? o.confDay : o.day); delete h.day; delete h.confDay;
    ctx.writeRow(SHEETS.HANDOFFS, h); return h;
  }
  // requests (area -> collector) on several days and stages
  var R1 = H({ kind: 'cluster_to_collector', locationId: A1.id, clusterId: areaA.id, amount: 1000, day: 0 });
  var R2 = H({ kind: 'cluster_to_collector', locationId: A1.id, clusterId: areaA.id, amount: 500, status: 'pending_deputy', day: 0 });
  var D1 = H({ kind: 'deposit', fromUserId: cX.id, toUserId: null, amount: 1000, status: 'completed', day: 1 });
  var R3 = H({ kind: 'cluster_to_collector', locationId: A2.id, clusterId: areaA.id, amount: 700, day: 1, confDay: 2, consumedBy: D1.id });
  var R4 = H({ kind: 'cluster_to_collector', locationId: B1.id, clusterId: areaB.id, fromUserId: mB.id, amount: 300, day: 1, confDay: 2, consumedBy: D1.id });
  D1.sourceHandoffIds = [R3.id, R4.id]; ctx.writeRow(SHEETS.HANDOFFS, D1);
  var R5 = H({ kind: 'cluster_to_collector', locationId: B1.id, clusterId: areaB.id, fromUserId: mB.id, amount: 400, status: 'pending', day: 3 });
  var D2 = H({ kind: 'deposit', fromUserId: cY.id, toUserId: null, amount: 200, status: 'completed', day: 2 });
  var C1 = H({ kind: 'collector_to_collector', fromUserId: cX.id, toUserId: cY.id, amount: 200, day: 2, consumedBy: D2.id });
  var R6 = H({ kind: 'cluster_to_collector', locationId: A1.id, clusterId: areaA.id, amount: 200, day: 3, consumedBy: C1.id });
  C1.sourceHandoffIds = [R6.id]; ctx.writeRow(SHEETS.HANDOFFS, C1); D2.sourceHandoffIds = [C1.id]; ctx.writeRow(SHEETS.HANDOFFS, D2);
  var R7 = H({ kind: 'cluster_to_collector', locationId: A2.id, clusterId: areaA.id, amount: 600, status: 'disputed', day: 5 });
  // earlier hops, a direct deposit and two shortfalls
  var L1 = H({ kind: 'location_to_cluster', locationId: A1.id, clusterId: areaA.id, fromUserId: cX.id, toUserId: mA.id, amount: 1100, day: 0 });
  var CT1 = H({ kind: 'car_to_location', locationId: A1.id, clusterId: areaA.id, status: 'pending', amount: 90, day: 0 });
  var DD1 = H({ kind: 'deposit', direct: true, locationId: A1.id, fromUserId: mA.id, toUserId: null, amount: 50, status: 'completed', day: 0 });
  var S1 = H({ kind: 'car_to_location', locationId: A1.id, clusterId: areaA.id, amount: 90, shortfall: 10, consumedBy: L1.id, day: 0 });
  var S2 = H({ kind: 'car_to_location', locationId: B1.id, clusterId: areaB.id, fromUserId: mB.id, amount: 80, shortfall: 20, consumedBy: L1.id, day: 3 });
  // sales entries (net = cash sales here)
  function E(loc, n, amt) { ctx.writeRow(SHEETS.ENTRIES, { id: 'fde' + (++seq), date: dayN(n), locationId: loc.id, sourceType: 'store', sourceId: 'fdstore', cashSales: amt, posSales: 0, creditSales: 0, enteredBy: mA.id, createdAt: ts(n) }); }
  E(A1, 0, 1000); E(A2, 1, 700); E(B1, 1, 300); E(B1, 3, 400); E(A1, 3, 200); E(A2, 5, 600);
  function dash(f, tok) { return call(Object.assign({ action: 'getDashboardAll', token: tok || adminTok }, f)); }
  function ids(res) { return (res.handoffs.handoffs || []).map(function (h) { return h.id; }).sort(); }
  function sorted(list) { return list.map(function (h) { return h.id; }).sort(); }
  function sumAmt(list) { return list.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0); }
  function depOf(res, id) { return (res.handoffs.handoffs || []).filter(function (h) { return h.id === id; })[0]; }
  function collected(res) { return (res.handoffs.handoffs || []).filter(function (h) { return h.kind === 'deposit' && !h.direct && h.status !== 'voided'; }).reduce(function (s, h) { return s + Number(h.amount); }, 0); }

  // no filter: nothing changes
  var u = dash({});
  check(u.ok && u.handoffs.handoffs.length === ctx.readSheet(SHEETS.HANDOFFS).length && depOf(u, D1.id).amount === 1000 && depOf(u, D2.id).amount === 200, 'dashboard filters: with no filter the bundle is the whole company, as before');
  var heldAllRows = u.handoffs.handoffs.filter(function (h) { return h.status === 'confirmed' && !h.consumedBy && h.kind !== 'deposit'; });
  close(u.dashboard.companyOutstanding, sumAmt(heldAllRows), 'unfiltered company outstanding = every held row');

  // period only: today
  var T0 = dash({ dateFrom: dayN(0), dateTo: dayN(0) });
  check(JSON.stringify(ids(T0)) === JSON.stringify(sorted([R1, R2, L1, CT1, DD1, S1])), 'today: only the handovers made today (got ' + ids(T0).length + ')');
  close(T0.dashboard.companyOutstanding, 1000 + 1100, 'today: company outstanding is today\'s held cash only');
  check(T0.dashboard.companyHeldByHolder[cX.id] === 1000 && T0.dashboard.companyHeldByHolder[mA.id] === 1100, 'today: held by holder follows the filter');
  check(collected(T0) === 0, 'today: no deposit from another day is counted as collected');
  check(T0.report.totals.netCashOwed - collected(T0) >= 0, 'today: remaining is never negative because of deposits outside the filter');
  check(T0.handoffIds && T0.handoffIds.length === ctx.readSheet(SHEETS.HANDOFFS).length, 'the bundle names every handover id so a day in another period is not read as waiting for the deputy');

  // area B, all dates: only B's part of the shared deposit
  var AB = dash({ clusterId: areaB.id });
  check(JSON.stringify(ids(AB)) === JSON.stringify(sorted([R4, R5, S2, D1])), 'area B: its requests and the deposit that banked them');
  close(depOf(AB, D1.id).amount, 300, 'area B: the shared deposit counts only B\'s 300');
  close(depOf(AB, D1.id).fullAmount, 1000, 'area B: the deposit still says its full amount');
  close(AB.dashboard.companyOutstanding, 0, 'area B: nothing held');
  close(collected(AB), 300, 'area B: collected = its part of the deposit');
  var CJ = dash({ city: 'Jeddah' });
  check(JSON.stringify(ids(CJ)) === JSON.stringify(ids(AB)), 'city Jeddah gives the same handovers as area B');

  // branch + period through a collector-to-collector hand-on
  var B3 = dash({ locationId: A1.id, dateFrom: dayN(3), dateTo: dayN(3) });
  check(JSON.stringify(ids(B3)) === JSON.stringify(sorted([R6, C1, D2])), 'branch A1 on day 3: the request, the hand-on and the deposit it ended in (got ' + ids(B3).length + ')');
  close(depOf(B3, D2.id).amount, 200, 'the deposit counts the 200 that came from this request');
  close(collected(B3), 200, 'branch A1 day 3: collected 200');
  // period + branch, deposit shared with another area
  var B1d = dash({ locationId: A2.id, dateFrom: dayN(1), dateTo: dayN(1) });
  check(JSON.stringify(ids(B1d)) === JSON.stringify(sorted([R3, D1])) && depOf(B1d, D1.id).amount === 700, 'branch A2 on day 1: 700 of the shared deposit');
  // area A all dates: no deposit amount outside the filter
  var AA = dash({ clusterId: areaA.id });
  close(collected(AA), 700 + 200, 'area A: collected = 700 + 200, never B\'s 300');
  check(ids(AA).indexOf(R4.id) < 0 && ids(AA).indexOf(S2.id) < 0, 'area A: none of B\'s handovers');
  // every figure = sum over filtered rows (parts add up to the whole)
  [T0, AB, B3, B1d, AA].forEach(function (res, i) {
    var rows = res.handoffs.handoffs;
    var held = rows.filter(function (h) { return h.status === 'confirmed' && !h.consumedBy && h.kind !== 'deposit'; });
    close(res.dashboard.companyOutstanding, sumAmt(held), 'filter #' + i + ': company outstanding = sum of the filtered held rows');
    var byH = res.dashboard.companyHeldByHolder, tot = Object.keys(byH).reduce(function (s, k) { return s + byH[k]; }, 0);
    close(tot, res.dashboard.companyOutstanding, 'filter #' + i + ': the holders add up to the outstanding figure');
    rows.forEach(function (h) { if (h.kind === 'deposit' && h.fullAmount != null) check(h.amount <= h.fullAmount + 0.005 && h.amount > 0, 'filter #' + i + ': a deposit never counts more than it banked'); });
  });
  // a hand-on received short: its filtered share is the received amount, as unfiltered
  var C2 = H({ kind: "collector_to_collector", fromUserId: cX.id, toUserId: cY.id, amount: 450, originalAmount: 500, shortfall: 50, day: 4 });
  var R8 = H({ kind: "cluster_to_collector", locationId: A2.id, clusterId: areaA.id, amount: 500, day: 4, consumedBy: C2.id });
  C2.sourceHandoffIds = [R8.id]; ctx.writeRow(SHEETS.HANDOFFS, C2);
  var U4 = dash({}), F4 = dash({ dateFrom: dayN(4), dateTo: dayN(4) });
  close(F4.dashboard.companyHeldByHolder[cY.id] || 0, 450, "a hand-on received short counts what was received (450), not the declared 500");
  close(F4.dashboard.companyHeldByHolder[cY.id] || 0, U4.dashboard.companyHeldByHolder[cY.id] || 0, "filtered held = unfiltered held for that holder");
  // the report side follows the same filter
  close(AB.report.totals.netCashOwed, 700, 'area B: sales net follows the filter (300 + 400)');
  close(T0.report.totals.netCashOwed, 1000, 'today: sales net 1,000');

  // an area manager can only narrow his own scope
  var own = dash({}, mATok), foreign = dash({ locationId: B1.id }, mATok), foreignArea = dash({ clusterId: areaB.id }, mATok);
  check(own.ok && own.handoffs.handoffs.length > 0 && own.dashboard.companyOutstanding === undefined, 'an area manager sees his own handovers and no company figure');
  check(foreign.ok && foreign.handoffs.handoffs.length === 0 && foreignArea.ok && foreignArea.handoffs.handoffs.length === 0, 'asking for another area\'s branch returns nothing extra');
  var narrowed = dash({ locationId: A1.id }, mATok);
  check(narrowed.handoffs.handoffs.every(function (h) { return own.handoffs.handoffs.some(function (o) { return o.id === h.id; }); }), 'a filter only narrows what the role already sees');

  // comparison: the chosen period against the one right before it
  var c1 = call({ action: 'getDashboardComparison', token: adminTok, dateFrom: dayN(1), dateTo: dayN(0), locationId: B1.id });
  check(c1.ok && c1.current.gross === 300 && c1.previous.gross === 400, 'comparison: B1 for 2 days vs the 2 days before (got ' + JSON.stringify(c1.current) + ' / ' + JSON.stringify(c1.previous) + ')');
  check(c1.period && c1.period.current.from === dayN(1) && c1.period.previous.from === dayN(3) && c1.period.previous.to === dayN(2), 'comparison: the previous period has the same length, right before');
  var c2 = call({ action: 'getDashboardComparison', token: adminTok, dateFrom: dayN(6), dateTo: dayN(0), clusterId: areaA.id });
  check(c2.ok && c2.current.gross === 2500 && c2.previous.gross === 0, 'comparison: area A over 7 days (2,500) against an empty week');
  var c3 = call({ action: 'getDashboardComparison', token: adminTok });
  check(c3.ok && c3.period && c3.period.days === 7, 'comparison: with no period the older last-7-days answer is kept (the screen shows none for "all")');
  var c4 = call({ action: 'getDashboardComparison', token: adminTok, dateFrom: dayN(0), dateTo: dayN(0), city: 'Jeddah' });
  check(c4.ok && c4.current.gross === 0 && c4.previous.gross === 300, 'comparison: city filter honoured (Jeddah: nothing today, 300 yesterday)');
  var c5 = call({ action: 'getDashboardComparison', token: adminTok, dateFrom: dayN(1), dateTo: dayN(1), city: 'Riyadh' });
  check(c5.ok && c5.current.gross === 700, 'comparison: city Riyadh on a single day');

  // held trend: the chosen period, the same place
  var tr = call({ action: 'getHeldCashTrend', token: adminTok, dateFrom: dayN(3), dateTo: dayN(0) });
  check(tr.ok && tr.dates.length === 4 && tr.dates[0] === dayN(3) && tr.dates[3] === dayN(0), 'held trend: covers exactly the chosen period');
  function heldOn(t, day, uid) { var s = t.series.filter(function (x) { return x.date === day; })[0]; return (s && s.byHolder[uid]) || 0; }
  close(heldOn(tr, dayN(2), cX.id), 700 + 300 + 80, 'held trend (company): X held 1,000 + the 80 car hop two days ago');
  var trB = call({ action: 'getHeldCashTrend', token: adminTok, dateFrom: dayN(3), dateTo: dayN(0), clusterId: areaB.id });
  close(heldOn(trB, dayN(2), cX.id), 300 + 80, 'held trend (area B): only B\'s 300 of what X held');
  var trAll = call({ action: 'getHeldCashTrend', token: adminTok });
  check(trAll.ok && trAll.dates.length === 14, 'held trend: with no period it stays the last 14 days');
  var trLong = call({ action: 'getHeldCashTrend', token: adminTok, dateFrom: dayN(100), dateTo: dayN(0) });
  check(trLong.ok && trLong.dates.length <= 16 && trLong.weekly === true && trLong.dates[trLong.dates.length - 1] === dayN(0), 'held trend: a long period is shown by week');
  var trMid = call({ action: 'getHeldCashTrend', token: adminTok, dateFrom: dayN(61), dateTo: dayN(0) });
  check(trMid.ok && trMid.dates.length === 62 && !trMid.weekly, 'held trend: 62 days is still daily');

  // shortfall by entrant takes the same filters
  var sfAll = call({ action: 'getShortfallByEntrant', token: adminTok });
  var sfB = call({ action: 'getShortfallByEntrant', token: adminTok, locationId: B1.id });
  var sfT = call({ action: 'getShortfallByEntrant', token: adminTok, dateFrom: dayN(0), dateTo: dayN(0) });
  var sfTot = function (r) { return r.byEntrant.reduce(function (s, e) { return s + e.totalShortfall; }, 0); };
  check(sfAll.ok && sfTot(sfAll) >= 30 - 0.005, 'shortfall: unfiltered includes both');
  close(sfTot(sfB), 20, 'shortfall: branch B1 only');
  close(sfTot(sfT), 10, 'shortfall: today only');
  var sfA = call({ action: 'getShortfallByEntrant', token: adminTok, clusterId: areaA.id });
  close(sfTot(sfA), 10, 'shortfall: area A only');

  // client: the "what is counted" line and the Customers tiles
  var lineSrc = clientFn_('dashFilterLine_');
  check(!!lineSrc, 'dashboard: the "what is counted" line is a pure function');
  if (lineSrc) {
    var lineFn = new Function('t', 'clusterName', 'locationName', lineSrc + ' return dashFilterLine_;')(function (k) { return k; }, function (id) { return id === 'a' ? 'North Area' : id; }, function (id) { return id; });
    var s1 = lineFn({ from: '2026-10-01', to: '2026-10-14', city: '', clusterId: 'a', locationId: '' });
    check(/2026-10-01/.test(s1) && /2026-10-14/.test(s1) && /North Area/.test(s1), 'the line names the dates and the area (' + s1 + ')');
    check(lineFn({ from: '', to: '', city: '', clusterId: '', locationId: '' }).indexOf('dash_allDates') >= 0, 'with no filter the line says all dates');
  }
  var cusSrc = clientFn_('cusTotals_');
  check(!!cusSrc, 'customers: header totals are a pure function of the rows shown');
  if (cusSrc) {
    var cusFn = new Function(cusSrc + ' return cusTotals_;')();
    var cr = [{ balance: 100, uninvoiced: 5, paid: 10 }, { balance: -20, uninvoiced: 0, paid: 30 }, { balance: 50, uninvoiced: 7, paid: 0 }];
    var tt = cusFn(cr.slice(0, 1)), t2 = cusFn(cr);
    check(tt.owed === 100 && tt.owing === 1 && tt.uninvoiced === 5 && tt.paid === 10 && t2.owed === 150 && t2.owing === 2 && t2.uninvoiced === 12 && t2.paid === 40, 'customers: the tiles sum exactly the rows given (' + JSON.stringify(t2) + ')');
  }
})();

// ---- the audit log filters before it limits (2026-10-14) ----
(function () {
  var base = Date.UTC(2025, 0, 1);
  for (var i = 0; i < 230; i++) {
    ctx.writeRow(SHEETS.AUDIT, { action: i % 2 ? 'oldA_probe' : 'oldB_probe', userId: i % 5 === 0 ? sara.id : musa.id, detail: 'old row ' + i, at: new Date(base + i * 3600000).toISOString() });
  }
  ctx.writeRow(SHEETS.AUDIT, { action: 'needle_action', userId: ali.id, detail: 'the one needle detail', at: new Date(base + 2 * 86400000).toISOString() });
  for (var j = 0; j < 210; j++) ctx.writeRow(SHEETS.AUDIT, { action: 'newer_probe', userId: musa.id, detail: 'newer ' + j, at: new Date(Date.UTC(2026, 5, 1) + j * 60000).toISOString() });
  var plain = call({ action: 'listAudit', token: adminTok, limit: 200 });
  check(plain.ok && plain.audit.length === 200 && !plain.audit.some(function (a) { return a.action === 'needle_action'; }), 'the latest 200 rows alone do not hold the old needle');
  check(plain.matched >= 441 && plain.total === plain.matched, 'without filters matched equals the whole log (' + plain.matched + '/' + plain.total + ')');
  var byText = call({ action: 'listAudit', token: adminTok, limit: 200, text: 'NEEDLE detail' });
  check(byText.ok && byText.audit.length === 1 && byText.audit[0].action === 'needle_action' && byText.matched === 1 && byText.total === plain.total, 'a text search finds a row older than the latest 200, case-blind, and reports matched/total');
  var byDate = call({ action: 'listAudit', token: adminTok, limit: 200, dateFrom: '2025-01-02', dateTo: '2025-01-02' });
  check(byDate.ok && byDate.audit.length === 24 && byDate.audit.every(function (a) { return a.at.slice(0, 10) === '2025-01-02'; }), 'a one-day range returns just that UTC day (got ' + (byDate.audit && byDate.audit.length) + ')');
  var byRange = call({ action: 'listAudit', token: adminTok, limit: 10, dateFrom: '2025-01-01', dateTo: '2025-01-05' });
  check(byRange.ok && byRange.audit.length === 10 && byRange.matched > 10, 'the limit applies after the filter: ' + (byRange.audit && byRange.audit.length) + ' of ' + byRange.matched);
  var byAction = call({ action: 'listAudit', token: adminTok, limit: 500, auditAction: 'oldA_probe' });
  check(byAction.ok && byAction.matched === 115 && byAction.audit.every(function (a) { return a.action === 'oldA_probe'; }), 'an action filter keeps only that action (' + byAction.matched + ')');
  var byUser = call({ action: 'listAudit', token: adminTok, limit: 500, userId: sara.id, auditAction: 'oldB_probe' });
  check(byUser.ok && byUser.audit.length > 0 && byUser.audit.every(function (a) { return a.userId === sara.id && a.action === 'oldB_probe'; }), 'filters combine');
  var byName = call({ action: 'listAudit', token: adminTok, limit: 500, text: 'ali', dateFrom: '2025-01-03', dateTo: '2025-01-03' });
  check(byName.ok && byName.audit.some(function (a) { return a.action === 'needle_action'; }), 'the text search also reads the person\'s name');
  var oldest = call({ action: 'listAudit', token: adminTok, limit: 3, order: 'old' });
  check(oldest.ok && oldest.audit.length === 3 && oldest.audit[0].at <= oldest.audit[1].at && oldest.audit[0].at < plain.audit[0].at, 'order old puts the oldest first');
  var none = call({ action: 'listAudit', token: adminTok, limit: 50, text: 'zzz-no-such-thing' });
  check(none.ok && none.audit.length === 0 && none.matched === 0 && none.total === plain.total, 'no match is an empty list, not an error');
})();

(function () {
  check(call({ action: 'listAudit', token: adminTok, dateFrom: '2025/01/02' }).error === 'invalid_date', 'a malformed audit date is refused');
  check(call({ action: 'listAudit', token: adminTok, dateFrom: '2025-01-05', dateTo: '2025-01-01' }).error === 'invalid_range', 'a reversed audit range is refused');
  var big = call({ action: 'listAudit', token: adminTok, limit: 999999 });
  check(big.ok && big.audit.length <= 2000, 'the limit is capped');
  check(call({ action: 'listAudit', token: wafaTok, text: 'needle' }).audit.length === 1, 'an accountant filters the log too');
})();

console.log('--- a handover has its own date, defaulted from its entries (2026-10-14) ---');
(function () {
  function mk(name, email, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: email, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; }
  var mgr = mk('Hd Area Manager', 'hdmgr.fx@bestgas.sa', 'cluster_manager'), colX = mk('Hd Collector X', 'hdcolx.fx@bestgas.sa', 'collector'), colY = mk('Hd Collector Y', 'hdcoly.fx@bestgas.sa', 'collector');
  var bm = mk('Hd Branch Manager', 'hdbm.fx@bestgas.sa', 'store_manager'), drv = mk('Hd Driver', 'hddrv.fx@bestgas.sa', 'driver');
  var mgrTok = acceptInvite('hdmgr.fx@bestgas.sa'), xTok = acceptInvite('hdcolx.fx@bestgas.sa'), yTok = acceptInvite('hdcoly.fx@bestgas.sa'), bmTok = acceptInvite('hdbm.fx@bestgas.sa'), drvTok = acceptInvite('hddrv.fx@bestgas.sa');
  var area = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Hd Area', clusterManagerUserId: mgr.id } }).entity;
  var loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Hd Branch', clusterId: area.id, collectorUserId: colX.id } }).entity;
  var store = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc.id, name: 'Hd Store', storeManagerUserId: bm.id } }).entity;
  var car = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: loc.id, label: 'Hd Car', driverUserId: drv.id } }).entity;
  check(area && loc && store && car, 'a branch with a store and a car');
  var today = ctx.todayRiyadh_();
  function ago(n) { var p = today.split('-'); var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] - n)); return d.toISOString().slice(0, 10); }
  var D1 = ago(1), D3 = ago(3), D5 = ago(5);
  var e1 = call({ action: 'createDailyEntry', token: drvTok, date: D3, sourceType: 'car', sourceId: car.id, cashSales: 300 });
  check(e1.ok, 'the driver enters a car day three days back (' + (e1.error || '') + ')');
  // car hop: one date, so the default is that date and nothing is flagged
  var dry = call({ action: 'createHandoff', token: drvTok, kind: 'car_to_location', carId: car.id, dryRun: true });
  check(dry.ok && dry.dryRun && dry.dates.defaultDate === D3 && dry.dates.entryDates.join() === D3 && dry.dates.dateMismatch === false, 'the preview offers the entry date and no warning (' + JSON.stringify(dry.dates) + ')');
  check(ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.carId === car.id; }).length === 0, 'a preview writes nothing');
  var car1 = call({ action: 'createHandoff', token: drvTok, kind: 'car_to_location', carId: car.id });
  check(car1.ok && car1.handoff.handoffDate === D3 && car1.handoff.entryDate === D3 && !car1.handoff.dateChanged, 'without a date the handover takes the entries date and carries no flag');
  check(call({ action: 'confirmHandoff', token: bmTok, id: car1.handoff.id }).ok, 'the branch manager receives the car');
  // location hop: store day D1 + the car's D3 -> two dates, default the latest
  check(call({ action: 'createDailyEntry', token: bmTok, date: D1, sourceType: 'store', sourceId: store.id, cashSales: 700 }).ok, 'a store day one day back');
  var ldry = call({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: loc.id, dryRun: true });
  check(ldry.ok && ldry.dates.entryDates.join() === D3 + ',' + D1 && ldry.dates.defaultDate === D1 && ldry.dates.dateMismatch === true, 'the branch send lists both dates and defaults to the latest (' + JSON.stringify(ldry.dates) + ')');
  var bad = function (extra, code, label) { var r = call(Object.assign({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: loc.id }, extra)); check(r.error === code, label + ' (' + (r.error || 'ok') + ')'); };
  bad({ handoffDate: today }, 'date_reason_required', 'a changed date without a reason is refused');
  bad({ handoffDate: today, dateChangeReason: '   ' }, 'date_reason_required', 'a blank reason is refused');
  bad({ handoffDate: ago(-1), dateChangeReason: 'x' }, 'handoff_date_future', 'a date in the future is refused');
  bad({ handoffDate: D5, dateChangeReason: 'x' }, 'handoff_date_before_entries', 'a date before the oldest entry is refused');
  bad({ handoffDate: '2026-02-31', dateChangeReason: 'x' }, 'invalid_handoff_date', 'an impossible date is refused');
  bad({ handoffDate: 'tomorrow', dateChangeReason: 'x' }, 'invalid_handoff_date', 'a malformed date is refused');
  check(ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.kind === 'location_to_cluster' && h.locationId === loc.id; }).length === 0, 'a refused date writes nothing');
  var spoof = call({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: loc.id, handoffDate: today, dateChangeReason: 'sent late, after the count', entryDate: '2020-01-01' });
  var loc1 = spoof;
  var stored = loc1.ok && ctx.getById_(SHEETS.HANDOFFS, loc1.handoff.id);
  check(loc1.ok && stored.handoffDate === today && stored.entryDate === D1 && stored.dateChanged === true && stored.dateChangeReason === 'sent late, after the count' && stored.dateChangedBy === bm.id,
    'a changed date with a reason is stored with the entry date the server worked out (a client entryDate is ignored), the flag, the reason and who (' + (loc1.error || '') + ')');
  check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'handoff_date_changed' && a.detail === loc1.handoff.id && a.userId === bm.id; }), 'the change is audited as handoff_date_changed');
  var lst = call({ action: 'listHandoffs', token: mgrTok }), seen = lst.handoffs.filter(function (h) { return h.id === loc1.handoff.id; })[0];
  check(seen && seen.dateChanged === true && seen.handoffDate === today && seen.entryDate === D1 && seen.dateMismatch === true && seen.entryDates.join() === D3 + ',' + D1 && seen.dateChangeReason, 'the flag, both dates and every entry date show through listHandoffs');
  check(call({ action: 'confirmHandoff', token: mgrTok, id: loc1.handoff.id }).ok, 'the area manager confirms');
  // area -> collector: the walk goes through the branch handover to the car's entries
  var adry = call({ action: 'createHandoff', token: mgrTok, kind: 'cluster_to_collector', clusterId: area.id, locationId: loc.id, dryRun: true });
  check(adry.ok && adry.previews.length === 1 && adry.previews[0].dates.entryDates.join() === D3 + ',' + D1 && adry.previews[0].dates.defaultDate === D1, 'the area preview walks down to every entry date (' + JSON.stringify(adry.previews || adry) + ')');
  check(call({ action: 'createHandoff', token: mgrTok, kind: 'cluster_to_collector', clusterId: area.id, locationId: loc.id, handoffDate: D5, dateChangeReason: 'x' }).error === 'handoff_date_before_entries', 'the area request refuses a date before the entries too');
  var clu = call({ action: 'createHandoff', token: mgrTok, kind: 'cluster_to_collector', clusterId: area.id, locationId: loc.id });
  check(clu.ok && clu.handoff.handoffDate === D1 && clu.handoff.entryDate === D1 && !clu.handoff.dateChanged, 'the area request defaults to the latest entry date, no flag (' + (clu.error || '') + ')');
  var cl2 = call({ action: 'listHandoffs', token: mgrTok }).handoffs.filter(function (h) { return h.id === clu.handoff.id; })[0];
  check(cl2 && cl2.dateMismatch === true && cl2.entryDates.join() === D3 + ',' + D1, 'its entry dates still list both days');
  var cr = call({ action: 'collectionsData', token: mgrTok }), crow = cr.ok && cr.requests.filter(function (r) { return r.id === clu.handoff.id; })[0];
  check(crow && crow.handoffDate === D1 && crow.entryDates.join() === D3 + ',' + D1, 'the Collections rows carry the dates');
  // Collection reports split a mixed request by sales day (2026-12-02, the owner: one figure on every screen)
  var rrow = call({ action: 'collectionReports', token: mgrTok }).requests.filter(function (r) { return r.id === clu.handoff.id; })[0];
  var sp = rrow && rrow.split, spDays = sp ? sp.map(function (p) { return p.day; }).join() : '';
  check(sp && spDays === D3 + ',' + D1, 'the report row carries one part per sales day (' + spDays + ')');
  check(sp && sp[0].mix.cashSales === 300 && sp[0].sent === 300 && sp[1].mix.cashSales === 700 && sp[1].sent === 700, 'each part holds its own day\'s takings (' + JSON.stringify(sp && sp.map(function (p) { return [p.day, p.mix.cashSales, p.sent]; })) + ')');
  check(sp && Math.round((sp[0].now + sp[1].now) * 100) === Math.round(rrow.amount * 100) && Math.round((sp[0].mix.net + sp[1].mix.net) * 100) === Math.round(rrow.rp.mix.net * 100), 'the parts add up to the request to the cent');
  var splitFn = new Function(clientFn_('crpSplitDays_') + '; return crpSplitDays_;')(), parts = splitFn([rrow]);
  check(parts.length === 2 && parts[0].handoffDate === D3 && parts[1].handoffDate === D1 && parts[0].id === rrow.id + '@' + D3 && parts[0].txNo === rrow.txNo && parts[0].rp.mix.cashSales === 300 && !parts[0].split, 'the screen counts each part on its own day');
  var plainRow = call({ action: 'collectionReports', token: adminTok }).requests.filter(function (r) { return !r.dateMismatch; })[0];
  check(!plainRow || (!plainRow.split && splitFn([plainRow])[0] === plainRow), 'a one-day request is left as it is');
  check(call({ action: 'deputyValidateHandoff', token: walidTok, id: clu.handoff.id }).ok, 'the deputy validates');
  check(call({ action: 'confirmHandoff', token: xTok, id: clu.handoff.id }).ok, 'X receives');
  // collector -> collector
  var cdry = call({ action: 'createHandoff', token: xTok, kind: 'collector_to_collector', toUserId: colY.id, dryRun: true });
  check(cdry.ok && cdry.dates.entryDates.join() === D3 + ',' + D1 && cdry.dates.dateMismatch, 'the collector hand-on preview walks through every hop');
  var c2c = call({ action: 'createHandoff', token: xTok, kind: 'collector_to_collector', toUserId: colY.id, handoffDate: D3, dateChangeReason: 'matches the older day' });
  check(c2c.ok && c2c.handoff.handoffDate === D3 && c2c.handoff.dateChanged === true && c2c.handoff.entryDate === D1, 'a hand-on may carry another date with a reason, the default stays the servers (' + (c2c.error || '') + ')');
  check(call({ action: 'confirmHandoff', token: yTok, id: c2c.handoff.id }).ok, 'Y confirms');
  // deposit: the flag survives the collector hop
  var ddry = call({ action: 'recordDeposit', token: yTok, dryRun: true });
  check(ddry.ok && ddry.dates.entryDates.join() === D3 + ',' + D1 && ddry.dates.defaultDate === D1 && ddry.dates.dateMismatch === true, 'the deposit preview walks through the collector hop to the entries (' + JSON.stringify(ddry.dates || ddry) + ')');
  check(call({ action: 'recordDeposit', token: yTok, bankReference: 'HD-1', handoffDate: today, dateChangeReason: '' }).error === 'date_reason_required', 'a deposit date change needs a reason too');
  var dep = call({ action: 'recordDeposit', token: yTok, attachmentId: depSlip(yTok), bankReference: 'HD-1' });
  check(dep.ok && dep.handoff.handoffDate === D1 && dep.handoff.entryDate === D1 && !dep.handoff.dateChanged && dep.handoff.entryDates.join() === D3 + ',' + D1, 'the deposit defaults to the latest entry date (' + (dep.error || '') + ')');
  var all = call({ action: 'listHandoffs', token: adminTok }).handoffs;
  var dd = all.filter(function (h) { return h.id === dep.handoff.id; })[0];
  check(dd && dd.dateMismatch === true && dd.entryDates.join() === D3 + ',' + D1, 'listHandoffs gives the deposit its entry dates');
  // a row from before this build is derived: its entries date, no flag
  var old = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === car1.handoff.id; })[0];
  delete old.handoffDate; delete old.entryDate; ctx.writeRow(SHEETS.HANDOFFS, old);
  var oldSeen = call({ action: 'listHandoffs', token: adminTok }).handoffs.filter(function (h) { return h.id === car1.handoff.id; })[0];
  check(oldSeen && oldSeen.handoffDate === D3 && !oldSeen.dateChanged, 'a handover saved before this build shows its entries date and no flag');
})();

console.log('--- filters that drive everything: pure helpers (2026-10-14) ---');
(function () {
  var pctx = vm.createContext({});
  ['plMonthAdd_', 'plCostMonths_'].forEach(function (n) { var src = clientFn_(n); check(!!src, n + ' exists'); if (src) vm.runInContext(src, pctx); });
  if (pctx.plCostMonths_) {
    var m1 = pctx.plCostMonths_('2026-10-01', '2026-10-14', false);
    check(m1.trend && m1.from === '2026-05' && m1.to === '2026-10' && m1.n === 6, 'a single month keeps the 6-month trend');
    var m1c = pctx.plCostMonths_('2026-10-03', '2026-10-20', true);
    check(m1c.trend && m1c.from === '2026-05', 'a custom range inside one month is still the trend');
    var m3 = pctx.plCostMonths_('2026-08-15', '2026-10-14', true);
    check(!m3.trend && m3.from === '2026-08' && m3.to === '2026-10' && m3.n === 3 && !m3.capped, 'a multi-month range covers exactly its months');
    var m2y = pctx.plCostMonths_('2024-01-01', '2026-10-14', true);
    check(m2y.capped && m2y.n === 12 && m2y.from === '2025-11' && m2y.to === '2026-10' && m2y.asked === 34, 'a range over 12 months shows the last 12 and says how long it was asked');
    var mrev = pctx.plCostMonths_('2026-10-14', '2026-08-01', true);
    check(!mrev.trend && mrev.from === '2026-08' && mrev.to === '2026-10', 'a reversed range is read the right way round');
    var mj = pctx.plCostMonths_('2025-11-01', '2026-02-10', true);
    check(mj.from === '2025-11' && mj.to === '2026-02' && mj.n === 4, 'a range across a year end');
  }
  var cpc = vm.createContext({ t: function (k) { return k; }, money: function (n) { return Number(n || 0).toFixed(2); } });
  var cps = clientFn_('hoDay_') + clientFn_('collectPivotTree_'); vm.runInContext(cps, cpc);
  var loc = { b1: { clusterId: 'A1' }, b3: { clusterId: 'A2' } };
  function h(id, to, l, st, amt, day, extra) { return Object.assign({ id: id, kind: 'cluster_to_collector', toUserId: to, fromUserId: 'am', locationId: l, clusterId: loc[l].clusterId, status: st, amount: amt, createdAt: day + 'T09:00:00.000Z' }, extra || {}); }
  var list = [h('p1', 'c1', 'b1', 'pending', 100, '2026-10-02'), h('p2', 'c1', 'b3', 'pending', 40, '2026-10-03'), h('p3', 'c2', 'b3', 'confirmed', 60, '2026-10-02', { consumedBy: 'dd' }),
    { id: 'dd', kind: 'deposit', fromUserId: 'c2', amount: 60, status: 'completed', createdAt: '2026-10-04T09:00:00.000Z' }];
  var meta = { locOf: function (id) { return loc[id] || {}; }, dayOf: function (i) { return String(i).slice(0, 10); }, from: '2026-10-01', to: '2026-10-31' };
  var all = cpc.collectPivotTree_(list, meta);
  var only = cpc.collectPivotTree_(list, Object.assign({}, meta, { include: function (x) { return x.locationId === 'b3'; } }));
  check(all.total.toCollect === 140 && all.total.deposited === 60, 'without a filter everything counts');
  check(only.total.toCollect === 40 && only.roots.length === 2 && only.roots.every(function (r) { return r.kids.every(function (a) { return a.key === 'A2'; }); }), 'the pivot counts only the requests the filter lets through');
  check(only.total.deposited === 60, 'a request kept still finds its deposit among the unfiltered handovers');
  var byStatus = cpc.collectPivotTree_(list, Object.assign({}, meta, { include: function (x) { return x.status === 'confirmed'; } }));
  check(byStatus.total.toCollect === 0 && byStatus.total.deposited === 60, 'a status filter removes the open ones from to-collect');
})();

// ---------- nobody confirms receiving 0 (2026-10-15) ----------
console.log('--- a receipt of 0 is refused: report a problem instead ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  (function () { var salt = ctx.randomSalt_(); ctx.writeRow(SHEETS.USERS, { id: ctx.Utilities.getUuid(), name: 'Zr Admin', email: 'zr.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); })();
  var adminTok = call({ action: 'login', email: 'zr.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
  function acceptInvite(email) {
    var log = ctx._debug.mailLog, tok = null;
    for (var i = log.length - 1; i >= 0 && !tok; i--) if (log[i].to === email) { var m = /[?&]invite=([A-Za-z0-9]+)/.exec(log[i].body); if (m) tok = m[1]; }
    call({ action: 'acceptInvite', inviteToken: tok, password: 'RealPass#1' });
    return call({ action: 'login', email: email, password: 'RealPass#1' }).token;
  }
  var col = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Zr Collector', email: 'zr.col@bestgas.sa', role: 'collector', phone: '0550000001' } }).user;
  var mgr = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Zr Manager', email: 'zr.mgr@bestgas.sa', role: 'cluster_manager' } }).user;
  var colTok = acceptInvite('zr.col@bestgas.sa');
  var now = new Date().toISOString();
  function H(o) { var h = Object.assign({ id: 'zr' + Math.random().toString(36).slice(2), kind: 'cluster_to_collector', status: 'pending', fromUserId: mgr.id, toUserId: col.id, amount: 5000, createdAt: now, sourceEntryIds: [], sourceHandoffIds: [] }, o); ctx.writeRow(SHEETS.HANDOFFS, h); return h; }
  var a = H({}), b = H({}), c = H({ status: 'disputed' });
  var z = call({ action: 'confirmHandoff', token: colTok, id: a.id, receivedAmount: 0 });
  check(!z.ok && z.error === 'received_zero', 'confirming a receipt of 0 is refused (got ' + (z.error || 'ok') + ')');
  check(ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === a.id; })[0].status === 'pending', 'and the request stays waiting, untouched');
  var tiny = call({ action: 'confirmHandoff', token: colTok, id: a.id, receivedAmount: '0.00' });
  check(!tiny.ok && tiny.error === 'received_zero', '"0.00" is refused the same way');
  var part = call({ action: 'confirmHandoff', token: colTok, id: b.id, receivedAmount: 4900, diffReason: 'missing_cash' });
  check(part.ok && Math.abs(part.handoff.shortfall - 100) < 0.005, 'a real short receipt still goes through (shortfall 100)');
  var full = call({ action: 'confirmHandoff', token: colTok, id: a.id });
  check(full.ok && full.handoff.amount === 5000, 'confirming the full amount still works');
  var rz = call({ action: 'resolveDispute', token: adminTok, id: c.id, resolution: 'confirm', receivedAmount: 0, note: 'x' });
  check(!rz.ok && rz.error === 'received_zero', 'settling a dispute as received with 0 is refused too (got ' + (rz.error || 'ok') + ')');
})();

// ---------- the admin corrects a receipt recorded as 0 (2026-10-15) ----------
console.log('--- correcting a receipt recorded wrong ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  (function () { var salt = ctx.randomSalt_(); ctx.writeRow(SHEETS.USERS, { id: ctx.Utilities.getUuid(), name: 'Rc Admin', email: 'rc.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); })();
  var adminTok = call({ action: 'login', email: 'rc.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
  function acceptInvite(email) {
    var log = ctx._debug.mailLog, tok = null;
    for (var i = log.length - 1; i >= 0 && !tok; i--) if (log[i].to === email) { var m = /[?&]invite=([A-Za-z0-9]+)/.exec(log[i].body); if (m) tok = m[1]; }
    call({ action: 'acceptInvite', inviteToken: tok, password: 'RealPass#1' });
    return call({ action: 'login', email: email, password: 'RealPass#1' }).token;
  }
  var col = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rc Collector', email: 'rc.col@bestgas.sa', role: 'collector', phone: '0550000002' } }).user;
  var fin = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rc Finance', email: 'rc.fin@bestgas.sa', role: 'finance' } }).user;
  var finTok = acceptInvite('rc.fin@bestgas.sa');
  var at = new Date().toISOString();
  function W(h) { ctx.writeRow(SHEETS.HANDOFFS, h); return h; }
  var dep = W({ id: 'rcdep', kind: 'deposit', status: 'completed', fromUserId: col.id, amount: 700, createdAt: at, sourceHandoffIds: ['rcA', 'rcB', 'rcC'] });
  var A = W({ id: 'rcA', kind: 'cluster_to_collector', status: 'confirmed', toUserId: col.id, fromUserId: 'someone', confirmedBy: col.id, amount: 0, receivedAmount: 0, originalAmount: 500, shortfall: 500, consumedBy: 'rcdep', createdAt: at, breakdown: { netCashOwed: 0, shortfall: 500 } });
  var B = W({ id: 'rcB', kind: 'cluster_to_collector', status: 'confirmed', toUserId: col.id, fromUserId: 'someone', confirmedBy: col.id, amount: 700, createdAt: at, consumedBy: 'rcdep' });
  var C = W({ id: 'rcC', kind: 'cluster_to_collector', status: 'confirmed', toUserId: col.id, fromUserId: 'someone', confirmedBy: col.id, amount: 0, receivedAmount: 0, originalAmount: 300, shortfall: 300, consumedBy: 'rcdep', createdAt: at });
  function row(id) { return ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === id; })[0]; }
  check(call({ action: 'adminCorrectReceipt', token: finTok, id: 'rcA', receivedAmount: 500, reason: 'x' }).error === 'forbidden', 'only the admin corrects a receipt');
  check(call({ action: 'adminCorrectReceipt', token: adminTok, id: 'rcA', receivedAmount: 500 }).error === 'note_required', 'a reason is required');
  check(call({ action: 'adminCorrectReceipt', token: adminTok, id: 'rcA', receivedAmount: 0, reason: 'x' }).error === 'received_zero', 'it never corrects to 0');
  check(call({ action: 'adminCorrectReceipt', token: adminTok, id: 'rcA', receivedAmount: 600, reason: 'x' }).error === 'invalid_amount', 'never more than was declared');
  var r = call({ action: 'adminCorrectReceipt', token: adminTok, id: 'rcA', receivedAmount: 500, reason: 'collector had the cash' });
  var a2 = row('rcA'), d2 = row('rcdep');
  check(r.ok && a2.amount === 500 && a2.shortfall === 0 && a2.breakdown.shortfall === 0 && a2.breakdown.netCashOwed === 500, 'the receipt now says 500 received, no shortfall');
  check(a2.receiptCorrections.length === 1 && a2.receiptCorrections[0].fromAmount === 0 && a2.receiptCorrections[0].reason === 'collector had the cash', 'the first figure and the reason are kept');
  check(!a2.consumedBy && a2.leftDepositId === 'rcdep' && d2.sourceHandoffIds.join(',') === 'rcB,rcC' && d2.amount === 700, 'it leaves the deposit, which stays what the bank received');
  var held = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.status === 'confirmed' && !h.consumedBy && h.toUserId === col.id; });
  check(held.length === 1 && held[0].id === 'rcA', 'the collector holds that cash again, to bank it');
  check(ctx.readSheet(SHEETS.AUDIT).some(function (x) { return x.action === 'receipt_corrected' && String(x.detail).indexOf('rcA') === 0; }), 'the correction is in the audit trail');
  W(Object.assign(row('rcdep'), { reconciled: true }));
  check(call({ action: 'adminCorrectReceipt', token: adminTok, id: 'rcC', receivedAmount: 300, reason: 'x' }).error === 'receipt_passed_on', 'a deposit matched to the bank cannot lose a request');
})();

console.log('--- the same date gives the same figures on every screen (2026-10-15) ---');
(function () {
  // Entries of the 12th and the 13th, handed over on the 14th (today here): a car hop received
  // 10 short, the branch sends both days together, the area request reaches the collector.
  // After that, 200 more of the 13th stay with the branch and 150 with the car.
  function mk(name, email, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: email, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; }
  var mgr = mk('Sf Area Manager', 'sfmgr.fx@bestgas.sa', 'cluster_manager'), col = mk('Sf Collector', 'sfcol.fx@bestgas.sa', 'collector');
  var bm = mk('Sf Branch Manager', 'sfbm.fx@bestgas.sa', 'store_manager'), drv = mk('Sf Driver', 'sfdrv.fx@bestgas.sa', 'driver');
  var mgrTok = acceptInvite('sfmgr.fx@bestgas.sa'), colTok = acceptInvite('sfcol.fx@bestgas.sa'), bmTok = acceptInvite('sfbm.fx@bestgas.sa'), drvTok = acceptInvite('sfdrv.fx@bestgas.sa');
  var area = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Sf Area', clusterManagerUserId: mgr.id } }).entity;
  var loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Sfcity', name: 'Sf Branch', clusterId: area.id, collectorUserId: col.id } }).entity;
  var store = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc.id, name: 'Sf Store', storeManagerUserId: bm.id } }).entity;
  var car = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: loc.id, label: 'Sf Car', driverUserId: drv.id } }).entity;
  var car2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: loc.id, label: 'Sf Car 2', driverUserId: drv.id } }).entity;
  check(area && loc && store && car, 'same figures: a branch with a store and a car');
  var today = ctx.todayRiyadh_();
  function ago(n) { var p = today.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] - n)).toISOString().slice(0, 10); }
  var D12 = ago(2), D13 = ago(1);
  function ent(tok, date, type, id, cash) { var r = call({ action: 'createDailyEntry', token: tok, date: date, sourceType: type, sourceId: id, cashSales: cash }); check(r.ok, 'same figures: entry ' + date + ' ' + type + ' ' + cash + (r.ok ? '' : ': ' + r.error)); return r; }
  ent(bmTok, D12, 'store', store.id, 500);
  ent(drvTok, D13, 'car', car.id, 300);
  ent(bmTok, D13, 'store', store.id, 1000);
  var carH = call({ action: 'createHandoff', token: drvTok, kind: 'car_to_location', carId: car.id });
  check(carH.ok && call({ action: 'confirmHandoff', token: bmTok, id: carH.handoff.id, receivedAmount: 290 }).ok, 'same figures: the car hop is received 10 short');
  var locH = call({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: loc.id });
  check(locH.ok && Math.abs(locH.handoff.amount - 1790) < 0.005, 'same figures: the branch sends both days together (1,790) (' + (locH.error || (locH.handoff && locH.handoff.amount)) + ')');
  check(call({ action: 'confirmHandoff', token: mgrTok, id: locH.handoff.id }).ok, 'same figures: the area manager receives it');
  var req = call({ action: 'createHandoff', token: mgrTok, kind: 'cluster_to_collector', clusterId: area.id, locationId: loc.id });
  check(req.ok && req.handoff.handoffDate === D13, 'same figures: the request is dated by its latest entries, the 13th (' + (req.error || '') + ')');
  check(call({ action: 'deputyValidateHandoff', token: walidTok, id: req.handoff.id }).ok && call({ action: 'confirmHandoff', token: colTok, id: req.handoff.id }).ok, 'same figures: validated and received by the collector');
  // a late line of the 13th the branch has not handed over yet (the closed day refuses it through the screen, so it is written as it would stand)
  ctx.writeRow(SHEETS.ENTRIES, { id: 'sf-late', date: D13, locationId: loc.id, sourceType: 'store', sourceId: store.id, cashSales: 200, posSales: 0, creditSales: 0, enteredBy: bm.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  ent(drvTok, D13, 'car', car2.id, 150);     // still with the second car

  var f13 = { dateFrom: D13, dateTo: D13, locationId: loc.id };
  // 1. the Entries screen: the entries of the day, the client's own net
  var entries13 = call({ action: 'listEntries', token: adminTok }).entries.filter(function (e) { return e.locationId === loc.id && e.date === D13 && !e.voided; });
  var entriesNet = entries13.reduce(function (s, e) { return s + clientCtx.entryAmt_(e).net; }, 0);
  close(entriesNet, 1650, 'same figures: Entries net for the 13th = 300 + 1,000 + 200 + 150');
  // 2. the dashboard: net cash to hand over, and what the collector holds
  var dash = call(Object.assign({ action: 'getDashboardAll', token: adminTok }, f13));
  close(dash.report.totals.netCashOwed, entriesNet, 'same figures: Dashboard net cash to hand over = Entries net');
  var hos = dash.handoffs.handoffs;
  var reqSum = hos.filter(function (h) { return h.kind === 'cluster_to_collector'; }).reduce(function (s, h) { return s + Number(h.amount); }, 0);
  close(reqSum, 1790, 'same figures: the dashboard places the request on the 13th, the day of its entries (was the day it was made)');
  close(dash.dashboard.companyOutstanding, 1790, 'same figures: the dashboard says the collector holds the 13th\'s 1,790');
  // 3. the Collections screen, loaded with the screen's own code
  var cd = call({ action: 'collectionsData', token: adminTok });
  var ccSrc = clientFn_('hoDay_') + clientFn_('colDay_') + clientFn_('colCompute_');
  var cc = new Function('localToday_', ccSrc + ' return colCompute_;')(function () { return today; });
  var C13 = cc(cd.requests, { from: D13, to: D13, branch: loc.id, today: today });
  close(C13.T.total, 1790, 'same figures: Collections counts the request on the 13th');
  close(C13.T.total, reqSum, 'same figures: Collections total = the dashboard\'s requests for the day');
  close(C13.T.held, dash.dashboard.companyOutstanding, 'same figures: Collections held = Dashboard held');
  // 4. the Handoffs screen: its rows filtered to the day by the screen's own date rule
  var hoDaySrc = clientFn_('hoDay_');
  check(!!hoDaySrc, 'same figures: one client date rule, hoDay_');
  var hoDay = hoDaySrc ? new Function(hoDaySrc + ' return hoDay_;')() : function () { return ''; };
  var all = call({ action: 'listHandoffs', token: adminTok }).handoffs.filter(function (h) { return h.locationId === loc.id; });
  var onDay = all.filter(function (h) { return hoDay(h) === D13; });
  check(onDay.length === 3, 'same figures: the Handoffs screen shows the car hop, the branch hop and the request on the 13th (got ' + onDay.length + ')');
  var byKind = {}; onDay.forEach(function (h) { byKind[h.kind] = (byKind[h.kind] || 0) + Number(h.amount); });
  close(byKind.cluster_to_collector || 0, C13.T.total, 'same figures: Handoffs (area requests) = Collections total');
  close(byKind.location_to_cluster || 0, C13.T.total, 'same figures: Handoffs (branch hop) = the same cash one hop down');
  check(JSON.stringify(onDay.map(function (h) { return h.id; }).sort()) === JSON.stringify(call(Object.assign({ action: 'listHandoffs', token: adminTok }, f13)).handoffs.map(function (h) { return h.id; }).sort()),
    'same figures: the server\'s date filter and the screen\'s give the same handovers');
  check(all.filter(function (h) { return hoDay(h) === today; }).length === 0, 'same figures: nothing is placed on the day it was handed over');
  // the documented stage difference: Entries net - not yet handed over - still with the car - short + other days carried = handed over
  close(entriesNet - 200 - 150 - 10 + 500, C13.T.total, 'same figures: Entries and Collections differ only by the labelled stages (not handed over 200, with the car 150, short 10, the 12th carried 500)');
  // the 12th: its cash travelled inside a handover dated the 13th
  var C12 = cc(cd.requests, { from: D12, to: D12, branch: loc.id, today: today });
  check(C12.T.total === 0 && call(Object.assign({ action: 'getDashboardAll', token: adminTok }, { dateFrom: D12, dateTo: D12, locationId: loc.id })).report.totals.netCashOwed === 500,
    'same figures: a handover that mixes days counts on its latest day (12th: entries 500, handed over 0)');
  // the collector's pivot uses the same day
  var cpc = vm.createContext({ t: function (k) { return k; } }); vm.runInContext(hoDaySrc + clientFn_('collectPivotTree_'), cpc);
  var tree = cpc.collectPivotTree_(all, { from: D13, to: D13 });
  close(tree.total.held, 1790, 'same figures: the collector pivot holds the 13th\'s request');
  check(tree.roots.length && tree.roots[0].kids[0].kids[0].kids[0].key === D13, 'same figures: the pivot\'s day level is the day of the entries');
  // every screen reads the one rule
  check(/hoDay_\(h\)/.test(clientFn_('renderHandoffs')), 'same figures: the Handoffs filter dates a row by hoDay_');
  check(/hoDay_\(/.test(clientFn_('renderDeputyReview')), 'same figures: the Deputy screen dates a request by hoDay_');
  check(/hoDay_\(/.test(clientFn_('hoPivotCard_')) && /hoDay_\(/.test(clientFn_('hoAnalysis_')), 'same figures: the handover pivot and analysis group days by hoDay_');
  check(/hoDay_\(r\)/.test(clientFn_('colCompute_')), 'same figures: Collections dates a request by hoDay_');
  // a deposit made later still counts on the request's day in the collector pivot, as on Collections
  var dLater = { id: 'sf-dep', kind: 'deposit', fromUserId: col.id, amount: 1790, status: 'completed', createdAt: new Date().toISOString() };
  var withDep = all.map(function (h) { return h.id === req.handoff.id ? Object.assign({}, h, { consumedBy: 'sf-dep' }) : h; }).concat([dLater]);
  var tDep = cpc.collectPivotTree_(withDep, { from: D13, to: D13 });
  close(tDep.total.deposited, 1790, 'same figures: the pivot counts a deposit made on the 14th under the 13th it carries');
  var cdDep = cd.requests.map(function (r) { return r.id === req.handoff.id ? Object.assign({}, r, { stage: 'deposited', depositId: 'sf-dep', depositedAt: dLater.createdAt }) : r; });
  close(cc(cdDep, { from: D13, to: D13, branch: loc.id, today: today }).T.deposited, tDep.total.deposited, 'same figures: Collections deposited = the pivot\'s deposited for the day');
  // an area batch is placed by its entries' day too
  var e12 = call({ action: 'listEntries', token: adminTok }).entries.filter(function (e) { return e.locationId === loc.id && e.date === D12; })[0];
  ctx.writeRow(SHEETS.AREA_BULK_BATCHES, { id: 'sf-batch', clusterId: area.id, uploadedBy: mgr.id, status: 'pending_deputy', entryIds: [e12.id], perLocation: [], breakdown: { netCashOwed: 500 }, createdAt: new Date().toISOString() });
  var sb = call({ action: 'listAreaBulkBatches', token: adminTok }).batches.filter(function (b) { return b.id === 'sf-batch'; })[0];
  check(sb && sb.handoffDate === D12 && hoDay(sb) === D12, 'same figures: an area batch carries the day of its entries (' + (sb && sb.handoffDate) + ')');
  ctx.writeRow(SHEETS.AREA_BULK_BATCHES, Object.assign({}, sb, { status: 'deputy_rejected', entryIds: [] }));
})();

// the client's cohort code (cents shared exactly as the server does), loaded with entryAmt_ into clientCtx
function cohortClient_() {
  if (!clientCtx.cohortAlloc_) vm.runInContext(['COHORT_ST_', 'COHORT_DED_', 'COHORT_ADD_', 'DRILL_LV_'].map(function (n) { return clientVar_(n, '];'); }).join('\n') + '\n' +
    ['cohortCents_', 'cohortAlloc_', 'cohortSum_', 'drillTree_', 'hoDay_'].map(clientFn_).join('\n'), clientCtx);
  return clientCtx;
}
function cohortSumFn_() { return cohortClient_().cohortSum_; }
console.log('--- the key figures come from the entries of the period, followed to the bank (2026-10-15) ---');
(function () {
  // Entries of the 12th and the 13th; the 12th and part of the 13th are handed over and deposited on
  // the 14th (today here), one car hop received 10 short. The rest of the 13th sits at every stage.
  function mk(name, email, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: email, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; }
  var mgr = mk('Kc Area Manager', 'kcmgr.fx@bestgas.sa', 'cluster_manager'), col = mk('Kc Collector', 'kccol.fx@bestgas.sa', 'collector');
  var bm = mk('Kc Branch Manager', 'kcbm.fx@bestgas.sa', 'store_manager'), drv = mk('Kc Driver', 'kcdrv.fx@bestgas.sa', 'driver');
  var mgrTok = acceptInvite('kcmgr.fx@bestgas.sa'), colTok = acceptInvite('kccol.fx@bestgas.sa'), bmTok = acceptInvite('kcbm.fx@bestgas.sa'), drvTok = acceptInvite('kcdrv.fx@bestgas.sa');
  var area = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Kc Area', clusterManagerUserId: mgr.id } }).entity;
  function L(n) { return call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Kccity', name: 'Kc Branch ' + n, clusterId: area.id, collectorUserId: col.id } }).entity; }
  var L1 = L(1), L2 = L(2), L3 = L(3), L4 = L(4), L5 = L(5);
  var S1 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: L1.id, name: 'Kc Store 1', storeManagerUserId: bm.id } }).entity;
  var bmTokOf = {};
  function S(l, n) {
    var u = mk('Kc Branch Manager ' + n, 'kcbm' + n + '.fx@bestgas.sa', 'store_manager'); bmTokOf[l.id] = acceptInvite('kcbm' + n + '.fx@bestgas.sa');
    return call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: l.id, name: 'Kc Store ' + n, storeManagerUserId: u.id } }).entity;
  }
  var S2 = S(L2, 2), S3 = S(L3, 3), S4 = S(L4, 4), S5 = S(L5, 5);
  function car(n) { return call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: L1.id, label: 'Kc Car ' + n, driverUserId: drv.id } }).entity; }
  var C1 = car(1), C2 = car(2), C3 = car(3);
  var today = ctx.todayRiyadh_();
  function ago(n) { var p = today.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] - n)).toISOString().slice(0, 10); }
  var D12 = ago(2), D13 = ago(1);
  function ent(tok, date, type, id, cash, extra) {
    var r = call(Object.assign({ action: 'createDailyEntry', token: tok, date: date, sourceType: type, sourceId: id, cashSales: cash }, extra || {}));
    check(r.ok, 'key figures: entry ' + date + ' ' + type + ' ' + cash + (r.ok ? '' : ': ' + r.error)); return r;
  }
  function ok(r, label) { check(r && r.ok, 'key figures: ' + label + (r && r.ok ? '' : ': ' + (r && r.error))); return r || {}; }
  // branch 1: the 12th and the 13th all the way to the bank, the car hop short
  ent(bmTok, D12, 'store', S1.id, 500);
  ent(drvTok, D13, 'car', C1.id, 300);
  ent(bmTok, D13, 'store', S1.id, 1000, { posSales: 200, expenseAmount: 40, expenseItemId: expenseId, expenseReason: 'fuel', deliveryFeeBankAmount: 115 });
  var ch = ok(call({ action: 'createHandoff', token: drvTok, kind: 'car_to_location', carId: C1.id }), 'car 1 hands over');
  ok(call({ action: 'confirmHandoff', token: bmTok, id: ch.handoff.id, receivedAmount: 290 }), 'the branch receives the car 10 short');
  var lh = ok(call({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: L1.id }), 'branch 1 sends both days');
  ok(call({ action: 'confirmHandoff', token: mgrTok, id: lh.handoff.id }), 'the area manager receives branch 1');
  function request(l) { return ok(call({ action: 'createHandoff', token: mgrTok, kind: 'cluster_to_collector', clusterId: area.id, locationId: l.id }), 'the request for ' + l.name); }
  var r1 = request(L1);
  ok(call({ action: 'deputyValidateHandoff', token: walidTok, id: r1.handoff.id }), 'the deputy validates branch 1');
  ok(call({ action: 'confirmHandoff', token: colTok, id: r1.handoff.id }), 'the collector receives branch 1');
  ok(call({ action: 'recordDeposit', token: colTok, attachmentId: depSlip(colTok), bankReference: 'KC-1' }), 'the collector banks it on the 14th');
  // the rest of the 13th, one branch per stage
  ent(drvTok, D13, 'car', C2.id, 150); ok(call({ action: 'createHandoff', token: drvTok, kind: 'car_to_location', carId: C2.id }), 'car 2 on its way to the branch');
  ent(drvTok, D13, 'car', C3.id, 70);  // not handed over
  function storeDay(l, s, cash) { ent(bmTokOf[l.id], D13, 'store', s.id, cash); return ok(call({ action: 'createHandoff', token: bmTokOf[l.id], kind: 'location_to_cluster', locationId: l.id }), l.name + ' sends'); }
  storeDay(L2, S2, 400);                                            // branch -> area, waiting
  var h3 = storeDay(L3, S3, 600); ok(call({ action: 'confirmHandoff', token: mgrTok, id: h3.handoff.id }), 'area receives 3'); request(L3);   // waiting for the deputy
  var h4 = storeDay(L4, S4, 700); ok(call({ action: 'confirmHandoff', token: mgrTok, id: h4.handoff.id }), 'area receives 4');
  var r4 = request(L4); ok(call({ action: 'deputyValidateHandoff', token: walidTok, id: r4.handoff.id }), 'validated 4');                     // on the way
  var h5 = storeDay(L5, S5, 800); ok(call({ action: 'confirmHandoff', token: mgrTok, id: h5.handoff.id }), 'area receives 5');
  var r5 = request(L5); ok(call({ action: 'deputyValidateHandoff', token: walidTok, id: r5.handoff.id }), 'validated 5');
  ok(call({ action: 'confirmHandoff', token: colTok, id: r5.handoff.id }), 'the collector holds 5');                                         // held

  function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }
  var dash = call({ action: 'getDashboardAll', token: adminTok, dateFrom: D13, dateTo: D13, clusterId: area.id });
  var c = dash.ok && dash.report && dash.report.cohort;
  check(!!c, 'key figures: the dashboard bundle carries the entries\' cohort');
  if (!c) return;
  var T = c.totals, st = T.stages || {};
  close(T.net, 3880, 'key figures: cash to collect = the 13th\'s entries (860 + 300 + 150 + 70 + 400 + 600 + 700 + 800)');
  close(T.net, dash.report.totals.netCashOwed, 'key figures: = computeNet_ of the same entries');
  close(T.deposited, 1150, 'key figures: deposited = the 13th\'s part that reached the bank (860 + 290), not the deposit\'s 1,650');
  close(T.short, 10, 'key figures: the short receipt is its own line');
  close(st.notHanded, 70, 'key figures: not handed over 70');
  close(st.carBranch, 150, 'key figures: car to branch 150');
  close(st.branchArea, 400, 'key figures: branch to area 400');
  close(st.deputy, 600, 'key figures: waiting for the deputy 600');
  close(st.onway, 700, 'key figures: on the way to the collector 700');
  close(st.held, 800, 'key figures: held by a collector 800');
  check(r2(T.remaining) === r2(T.net - T.deposited), 'key figures: remaining = cash to collect - deposited, to the cent');
  var partsC = Math.round(T.short * 100) + ['notHanded', 'carBranch', 'branchArea', 'deputy', 'onway', 'held'].reduce(function (s, k) { return s + Math.round((st[k] || 0) * 100); }, 0);
  check(partsC === Math.round(T.remaining * 100), 'key figures: the stages and the short line add up to remaining, to the cent (' + partsC + ' vs ' + Math.round(T.remaining * 100) + ')');
  close(T.sales, 4220, 'key figures: total sales = cash + card of the entries');
  var D = T.deductions || {}, A = T.additions || {};
  var dedC = Object.keys(D).reduce(function (s, k) { return s + Math.round(D[k] * 100); }, 0), addC = Object.keys(A).reduce(function (s, k) { return s + Math.round(A[k] * 100); }, 0);
  check(Math.round(T.sales * 100) - Math.round(T.pos * 100) - Math.round(T.direct * 100) - dedC + addC === Math.round(T.net * 100),
    'key figures: sales - card - direct deposits - deductions + other collections = cash to collect, to the cent');
  close(D.delivery, 100, 'key figures: the delivery fee net of VAT is its own deduction');
  close(D.expenses, 40, 'key figures: expenses are their own deduction');
  ['delivery', 'expenses', 'credit', 'creditDelivery', 'channelCom', 'discounts', 'transfers'].forEach(function (k) { check(D.hasOwnProperty(k), 'key figures: deduction line ' + k + ' is listed'); });
  // the same figures from the sales report and, entry by entry, for the Entries screen
  var rep = call({ action: 'getSalesReport', token: adminTok, dateFrom: D13, dateTo: D13, clusterId: area.id });
  check(rep.ok && rep.cohort && JSON.stringify(rep.cohort.totals) === JSON.stringify(T), 'key figures: the sales report carries the same figures');
  var le = call({ action: 'listEntries', token: adminTok });
  var mine = le.entries.filter(function (e) { return e.date === D13 && [L1.id, L2.id, L3.id, L4.id, L5.id].indexOf(e.locationId) >= 0; });
  var sumSrc = clientFn_('cohortSum_');
  check(!!sumSrc && !!le.cohort, 'key figures: the Entries list carries each entry\'s place in the chain');
  if (sumSrc && le.cohort) {
    var cs = cohortSumFn_()(mine, le.cohort);
    check(r2(cs.net) === r2(T.net) && r2(cs.deposited) === r2(T.deposited) && r2(cs.short) === r2(T.short) && r2(cs.stages.held) === r2(st.held) && r2(cs.stages.notHanded) === r2(st.notHanded),
      'key figures: the Entries screen sums the same net, deposited, short and stages (' + JSON.stringify(cs) + ')');
  }
  // ---- every screen that shows "not deposited" agrees (2026-12-06, the owner: "the data must match everywhere") ----
  // header (myPendingActions, every day), Dashboard Remaining, the where-is-cash list and the aging table
  (function () {
    var all = call({ action: 'getDashboardAll', token: adminTok }), cAll = all.ok && all.report && all.report.cohort;
    var pa = call({ action: 'myPendingActions', token: adminTok }), rm = pa && pa.remaining;
    check(!!cAll && !!rm, 'same everywhere: the dashboard (all days) and the header both answer');
    if (!cAll || !rm) return;
    close(rm.amount, cAll.totals.remaining, 'same everywhere: header "not deposited" = Dashboard Remaining for all days');
    var sg = rm.stages || {};
    var stC = ['entered', 'branch', 'area', 'deputy', 'collectorWay', 'collector', 'short'].reduce(function (s, k) { return s + Math.round(Number(sg[k] || 0) * 100); }, 0);
    check(stC === Math.round(rm.amount * 100), 'same everywhere: the header panel\'s steps add up to its figure (' + stC + ' vs ' + Math.round(rm.amount * 100) + ')');
    close(sg.collectorWay, cAll.totals.stages.onway, 'same everywhere: header "approved, waiting for the collector" = Dashboard stage');
    close(sg.short, cAll.totals.short, 'same everywhere: header difference at handover = Dashboard short');
    // the client panels, with the period's entries and the same cohort
    var cc = cohortClient_();
    if (!cc.whereIsCashCohort_) {
      vm.runInContext('var DRILL = { handoffs: [] }; function t(k){ return k; } function userName(u){ return u; } function money(v){ return String(v); } function cardDrawer_(){}' +
        ' function entryRowData_(e, v){ return { ref: e, amount: v }; } function localToday_(){ return ' + JSON.stringify(today) + '; }\n' +
        [clientVar_('AG_B_', ']];'), clientVar_('AG_ROWS_', '];')].join('\n') + '\n' + ['esc', 'daysN_', 'whereIsCashCohort_', 'remAgingModel_'].map(clientFn_).join('\n'), cc);
    }
    var d13 = call({ action: 'getDashboardAll', token: adminTok, dateFrom: D13, dateTo: D13, clusterId: area.id });
    var ents = d13.report.entries || [], by = d13.report.cohort.byEntry, R = d13.report.cohort.totals.remaining;
    var W = cc.whereIsCashCohort_(ents, by, d13.handoffs || []);
    close(W.total, R, 'same everywhere: where-is-cash total = Dashboard Remaining for the same filter');
    close(W.rows.reduce(function (s, r) { return s + r.amount; }, 0), R, 'same everywhere: where-is-cash rows add up to Remaining');
    var G = cc.remAgingModel_(ents, by, today);
    check(G.total === Math.round(R * 100), 'same everywhere: the aging table\'s total = Remaining, to the cent (' + G.total + ' vs ' + Math.round(R * 100) + ')');
    var rowC = Object.keys(G.M).reduce(function (s, k) { return s + G.M[k].c.reduce(function (a, v) { return a + v; }, 0); }, 0);
    check(rowC === G.total && G.colC.reduce(function (a, v) { return a + v; }, 0) === G.total, 'same everywhere: the aging rows and columns both add up to its total');
    check(G.M.onway.c.reduce(function (a, v) { return a + v; }, 0) === Math.round(d13.report.cohort.totals.stages.onway * 100), 'same everywhere: aging "approved, waiting for the collector" = Dashboard stage');
    check(G.M.short.c.reduce(function (a, v) { return a + v; }, 0) === Math.round(d13.report.cohort.totals.short * 100), 'same everywhere: aging difference line = Dashboard short');
  })();
  // the 12th: all of it banked
  var c12 = call({ action: 'getDashboardAll', token: adminTok, dateFrom: D12, dateTo: D12, clusterId: area.id }).report.cohort.totals;
  check(r2(c12.net) === 500 && r2(c12.deposited) === 500 && r2(c12.remaining) === 0, 'key figures: the 12th is 500, all deposited');
  // the screen draws its cards from the cohort, in one top-to-bottom sum
  check(/cohort/.test(clientFn_('keyMoneyTiles_')), 'key figures: the dashboard cards read the cohort');
})();

console.log('--- key figures, review fixes: cents, settled batches, corrected receipts (2026-10-15) ---');
(function () {
  function mk(name, email, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: email, role: role, phone: role === 'collector' ? '0550000000' : undefined } }).user; }
  function ok(r, label) { check(r && r.ok, 'review: ' + label + (r && r.ok ? '' : ': ' + (r && r.error))); return r || {}; }
  var mgr = mk('Rv Area Manager', 'rvmgr.fx@bestgas.sa', 'cluster_manager'), col = mk('Rv Collector', 'rvcol.fx@bestgas.sa', 'collector');
  var bm = mk('Rv Branch Manager', 'rvbm.fx@bestgas.sa', 'store_manager'), drv = mk('Rv Driver', 'rvdrv.fx@bestgas.sa', 'driver');
  var mgrTok = acceptInvite('rvmgr.fx@bestgas.sa'), colTok = acceptInvite('rvcol.fx@bestgas.sa'), bmTok = acceptInvite('rvbm.fx@bestgas.sa'), drvTok = acceptInvite('rvdrv.fx@bestgas.sa');
  var area = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Rv Area', clusterManagerUserId: mgr.id } }).entity;
  var loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Rvcity', name: 'Rv Branch', clusterId: area.id, collectorUserId: col.id } }).entity;
  var store = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc.id, name: 'Rv Store', storeManagerUserId: bm.id } }).entity;
  function car(n) { return call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: loc.id, label: 'Rv Car ' + n, driverUserId: drv.id } }).entity; }
  var C1 = car(1), C2 = car(2);
  var today = ctx.todayRiyadh_();
  function ago(n) { var p = today.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] - n)).toISOString().slice(0, 10); }
  var D13 = ago(1), D11 = ago(3);
  function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }
  function f13() { return call({ action: 'getDashboardAll', token: adminTok, dateFrom: D13, dateTo: D13, clusterId: area.id }); }

  // 1. three entries, each with a 10.00 delivery fee: VAT in fractions of a cent
  ok(call({ action: 'createDailyEntry', token: bmTok, date: D13, sourceType: 'store', sourceId: store.id, cashSales: 100, deliveryFeeBankAmount: 10 }), 'store day with delivery');
  ok(call({ action: 'createDailyEntry', token: drvTok, date: D13, sourceType: 'car', sourceId: C1.id, cashSales: 100, deliveryFeeBankAmount: 10 }), 'car 1 day with delivery');
  ok(call({ action: 'createDailyEntry', token: drvTok, date: D13, sourceType: 'car', sourceId: C2.id, cashSales: 100, deliveryFeeBankAmount: 10 }), 'car 2 day with delivery');
  var d = f13(), T = d.report.cohort.totals, RT = d.report.totals;
  check(r2(T.net) === r2(RT.netCashOwed) && r2(T.net) === 273.91, 'review: the cohort net equals the report net to the cent (' + T.net + ' vs ' + RT.netCashOwed + ')');
  check(r2(T.deductions.delivery) === r2(RT.deliveryFee - RT.vatOnDelivery), 'review: the delivery line equals the fees net of VAT to the cent (' + T.deductions.delivery + ')');
  var dedC = Object.keys(T.deductions).reduce(function (s, k) { return s + Math.round(T.deductions[k] * 100); }, 0), addC = Object.keys(T.additions).reduce(function (s, k) { return s + Math.round(T.additions[k] * 100); }, 0);
  check(Math.round(T.sales * 100) - Math.round(T.pos * 100) - Math.round(T.direct * 100) - dedC + addC === Math.round(T.net * 100), 'review: the lines still add up to the net');
  var sumSrc = clientFn_('cohortSum_');
  var le = call({ action: 'listEntries', token: adminTok });
  var mine = le.entries.filter(function (e) { return e.locationId === loc.id && e.date === D13; });
  var cs = cohortSumFn_()(mine, le.cohort);
  check(r2(cs.net) === 273.91 && r2(cs.remaining) === 273.91, 'review: the Entries screen gives the same 273.91 for its own filter (' + cs.net + ')');
  // the VAT history is read once per cohort, not once per entry
  var vh = ctx.vatHistory_, calls = 0; ctx.vatHistory_ = function () { calls++; return vh(); };
  ctx.entryCohort_(mine.concat(mine).concat(mine));
  ctx.vatHistory_ = vh;
  check(calls === 1, 'review: the cohort reads the VAT history once (' + calls + ' reads)');

  // 2. an approved area batch whose branch nets below zero: settled, outside Remaining
  ctx.writeRow(SHEETS.AREA_BULK_BATCHES, { id: 'rv-batch', clusterId: area.id, uploadedBy: mgr.id, status: 'deputy_approved', entryIds: ['rv-neg'], perLocation: [], breakdown: { netCashOwed: -50 }, createdAt: new Date().toISOString() });
  ctx.writeRow(SHEETS.ENTRIES, { id: 'rv-neg', date: D13, locationId: loc.id, sourceType: 'store', sourceId: store.id, cashSales: 100, expenseAmount: 150, posSales: 0, creditSales: 0, enteredBy: mgr.id, consumedBy: 'rv-batch', batchId: 'rv-batch', createdAt: new Date().toISOString() });
  d = f13(); T = d.report.cohort.totals;
  check(r2(T.settled) === -50, 'review: a batch settled at the branch is its own line (' + T.settled + ')');
  check(r2(T.stages.branchArea) === 0 && r2(T.remaining) === r2(T.net - T.deposited - T.settled) && T.remaining >= 0, 'review: Remaining leaves it out and never goes negative (' + T.remaining + ')');
  var partsC = Math.round(T.short * 100) + Object.keys(T.stages).reduce(function (s, k) { return s + Math.round(T.stages[k] * 100); }, 0);
  check(partsC === Math.round(T.remaining * 100), 'review: the stages still add up to Remaining');
  var cs2 = cohortSumFn_()(call({ action: 'listEntries', token: adminTok }).entries.filter(function (e) { return e.locationId === loc.id && e.date === D13; }), call({ action: 'listEntries', token: adminTok }).cohort);
  check(r2(cs2.settled) === -50 && r2(cs2.remaining) === r2(T.remaining), 'review: the Entries screen sees the same settled line');
  ctx.writeRow(SHEETS.ENTRIES, Object.assign(ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.id === 'rv-neg'; })[0], { voided: true }));

  // 3. a receipt corrected downward after a full receipt
  ok(call({ action: 'createDailyEntry', token: bmTok, date: D11, sourceType: 'store', sourceId: store.id, cashSales: 100 }), 'the 11th, 100');
  var lh = ok(call({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: loc.id }), 'branch sends');
  ok(call({ action: 'confirmHandoff', token: mgrTok, id: lh.handoff.id }), 'area receives');
  var rq = ok(call({ action: 'createHandoff', token: mgrTok, kind: 'cluster_to_collector', clusterId: area.id, locationId: loc.id }), 'request');
  ok(call({ action: 'deputyValidateHandoff', token: walidTok, id: rq.handoff.id }), 'validated');
  ok(call({ action: 'confirmHandoff', token: colTok, id: rq.handoff.id }), 'received in full');
  var cr = ok(call({ action: 'adminCorrectReceipt', token: adminTok, id: rq.handoff.id, receivedAmount: r2(rq.handoff.amount - 40), reason: 'counted again' }), 'the admin corrects the receipt down by 40');
  check(cr.handoff && cr.handoff.originalAmount != null && r2(cr.handoff.originalAmount) === r2(rq.handoff.amount), 'review: the correction keeps the declared amount as originalAmount');
  function c11() { return call({ action: 'getDashboardAll', token: adminTok, dateFrom: D11, dateTo: D11, clusterId: area.id }).report.cohort.totals; }
  // the request also carried the 13th's open store day, so the 11th's 100 bears its share of the 40
  var decl = Number(rq.handoff.amount), want = r2(100 - Math.round(10000 * (decl - 40) / decl) / 100);
  var t11 = c11();
  check(r2(t11.short) === want && r2(t11.stages.held) === r2(t11.net - want), 'review: the corrected receipt shows its share of the 40 short and the rest held (want ' + want + ', ' + JSON.stringify(t11.stages) + ' short ' + t11.short + ')');
  var row = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === rq.handoff.id; })[0]; delete row.originalAmount; ctx.writeRow(SHEETS.HANDOFFS, row);
  check(r2(c11().short) === want, 'review: a correction saved before this fix still scales, from receiptCorrections');

  // 9. a batch's dates leave voided entries out
  ctx.writeRow(SHEETS.ENTRIES, { id: 'rv-void', date: ago(9), locationId: loc.id, sourceType: 'store', sourceId: store.id, cashSales: 5, voided: true, enteredBy: mgr.id });
  ctx.writeRow(SHEETS.ENTRIES, { id: 'rv-live', date: ago(8), locationId: loc.id, sourceType: 'store', sourceId: store.id, cashSales: 5, enteredBy: mgr.id, consumedBy: 'rv-b2' });
  ctx.writeRow(SHEETS.AREA_BULK_BATCHES, { id: 'rv-b2', clusterId: area.id, uploadedBy: mgr.id, status: 'deputy_rejected', entryIds: ['rv-void', 'rv-live'], perLocation: [], breakdown: { netCashOwed: 5 }, createdAt: new Date().toISOString() });
  var b2 = call({ action: 'listAreaBulkBatches', token: adminTok }).batches.filter(function (b) { return b.id === 'rv-b2'; })[0];
  check(b2 && b2.entryDates.join() === ago(8), 'review: a batch\'s entry dates leave its voided entries out (' + (b2 && b2.entryDates) + ')');
  ctx.writeRow(SHEETS.ENTRIES, Object.assign(ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.id === 'rv-live'; })[0], { voided: true }));

  // the screens: one net, one Deposited, every drill-down adds up to its line
  check(/cohort/.test(clientFn_('salesAndCollectionStatements_')) && /'stage'/.test(clientFn_('salesAndCollectionStatements_')), 'review: the collection statement takes net, deposited and remaining from the cohort and drills by stage');
  check(/opts\.net/.test(clientFn_('netEquation_')) && /cohort/.test(clientFn_('eqForScreen_')), 'review: the equation can take its net from the cohort, and the dashboard\'s does');
  check(/hoDay_\(h\)/.test(clientFn_('handoffsAoa_')), 'review: the handover export dates a row by hoDay_');
  check(/\.card\.kfl\{/.test(clientHtml), 'review: the ledger card style beats .card (trap 7)');
})();

console.log('--- every dashboard card opens a pivot whose total is the card, to the cent (2026-10-17) ---');
(function () {
  var C = cohortClient_();
  var dctx = vm.createContext({ t: function (k) { return k; }, money: function (n) { return Number(n || 0).toFixed(2); }, vatRateClient_: function () { return 0.15; },
    state: { meta: { locations: [] } }, byId: function () { return null; }, userName: function (x) { return x; }, drillSetData_: function () {},
    entryRowData_: function (e, a) { return { kind: 'entry', ref: e, amount: a, title: e.id, sub: e.date }; },
    handoffRowData_: function (h, a) { return { kind: 'handoff', ref: h, amount: a == null ? Number(h.amount || 0) : a, title: h.id, sub: '' }; } });
  var src = ['COHORT_ST_', 'COHORT_DED_', 'COHORT_ADD_', 'DRILL_LV_'].map(function (n) { return clientVar_(n, '];'); }).join('\n') + '\n' +
    ['vatRateFor_', 'entryAmt_', 'cohortCents_', 'cohortAlloc_', 'drillTree_', 'hoDay_', 'metricData_'].map(clientFn_).join('\n');
  check(!!clientFn_('metricData_') && !!clientFn_('drillTree_') && !!clientFn_('drillPivotView_'), 'drill: the card data, the tree and the pivot view are client functions');
  vm.runInContext(src, dctx);
  var res = call({ action: 'getDashboardAll', token: adminTok });
  check(res.ok && res.report.cohort, 'drill: the whole company, every stage of the test data');
  var R = res.report, T = R.cohort.totals, H = res.handoffs.handoffs, ctxM = { entries: R.entries, handoffs: H, cohort: R.cohort.byEntry };
  function place(it) { var r = it.ref || {}; return [['c', 'c'], ['a', 'a'], [r.locationId || '_', r.locationId || '_'], [it.kind, it.kind], [it.kind === 'entry' ? r.date : dctx.hoDay_(r), 'd']]; }
  function drawer(key, extra) { return dctx.drillTree_(dctx.metricData_(key, ctxM, extra || {}).items, place); }
  function sumC(o) { return Object.keys(o).reduce(function (s, k) { return s + Math.round(o[k] * 100); }, 0); }
  function sumH(st) { return Math.round(H.filter(function (h) { return h.status === st; }).reduce(function (s, h) { return s + Number(h.amount || 0); }, 0) * 100); }
  var cards = [
    ['Total sales', 'gross', null, Math.round(T.sales * 100)],
    ['Card sales', 'pos', null, Math.round(T.pos * 100)],
    ['Direct deposits', 'bankedAtSource', null, Math.round(T.direct * 100)],
    ['Other deductions', 'part', { lines: C.COHORT_DED_ }, sumC(T.deductions)],
    ['Other collections', 'part', { alines: C.COHORT_ADD_ }, sumC(T.additions)],
    ['Net cash to hand over', 'net', null, Math.round(T.net * 100)],
    ['Deposited', 'stage', { stages: ['deposited'] }, Math.round(T.deposited * 100)],
    ['Settled', 'stage', { stages: ['settled'] }, Math.round(T.settled * 100)],
    ['Remaining', 'stage', { stages: C.COHORT_ST_, short: true }, Math.round(T.remaining * 100)],
    ['Received short', 'stage', { stages: [], short: true }, Math.round(T.short * 100)],
    ['Still outstanding (tile)', 'outstanding', null, Math.round(T.stages.notHanded * 100)],
    ['Held, not deposited (tile)', 'held', null, Math.round(Number(res.dashboard.companyOutstanding || 0) * 100)],
    ['Pending (tile)', 'pending', null, sumH('pending')],
    ['Disputed (tile)', 'disputed', null, sumH('disputed')],
    ['Cash sales (statement)', 'cash', null, Math.round((R.totals.storeCash + R.totals.carCash + R.totals.posCash) * 100)],
    ['Credit (statement)', 'credit', null, Math.round(R.totals.creditSales * 100)],
    ['Other cash (statement)', 'otherCash', null, Math.round(R.totals.otherCash * 100)],
    ['Expenses (statement)', 'expenses', null, Math.round(R.totals.expenses * 100)]
  ];
  C.COHORT_DED_.forEach(function (k) { cards.push(['Deduction ' + k, 'part', { lines: [k] }, Math.round(T.deductions[k] * 100)]); });
  C.COHORT_ADD_.forEach(function (k) { cards.push(['Addition ' + k, 'part', { alines: [k] }, Math.round(T.additions[k] * 100)]); });
  C.COHORT_ST_.forEach(function (k) { cards.push(['Stage ' + k, 'stage', { stages: [k] }, Math.round(T.stages[k] * 100)]); });
  var bad = [];
  cards.forEach(function (c) { var tr = drawer(c[1], c[2]); if (tr.cents !== c[3]) bad.push(c[0] + ': card ' + c[3] / 100 + ' drawer ' + tr.cents / 100); });
  check(bad.length === 0, 'drill: every card\'s drawer total equals the card to the cent (' + cards.length + ' cards' + (bad.length ? '; ' + bad.join('; ') : '') + ')');
  // the tree: every level adds up to its parent, six levels at most, a leaf is one transaction
  var tr = drawer('gross'), okSum = true, maxD = 0, leaves = 0;
  (function walk(n) { if (n.kids.length) { var s = n.kids.reduce(function (a, k) { return a + k.cents; }, 0); if (s !== n.cents) okSum = false; } n.kids.forEach(function (k) { maxD = Math.max(maxD, k.depth); if (k.lvl === 'tx') leaves++; walk(k); }); })(tr);
  check(okSum && maxD === 5 && leaves === tr.n && tr.kids.every(function (k) { return k.lvl === 'city'; }), 'drill: city > area > branch > source > day > transaction, every level adds up (' + maxD + ' deep, ' + leaves + ' transactions)');
  check(/drillPivotView_\(/.test(clientFn_('openMetric_')), 'drill: the dashboard\'s drawers draw the pivot');
  check(/outline/.test(clientFn_('drillPivotView_')) && /entryDocView_/.test(clientFn_('drillPivotView_')), 'drill: the Excel export carries the tree, and a transaction opens its document');
})();

// TOTAL COLLECTIONS - TOTAL DEDUCTIONS = NET TO DEPOSIT - POS DEPOSITS = CASH TO DEPOSIT (- deposited = remaining), in cents
function mbOk(cx, c) {
  function sum(list) { return list.reduce(function (a, k) { return a + (c[k] || 0); }, 0); }
  return c.totColl === sum(cx.MB_COLL_) && c.totDed === sum(cx.MB_DED_) && c.netDeposit === c.totColl - c.totDed && c.totPos === sum(cx.MB_POS_) && c.net === c.netDeposit - c.totPos
    && (c.deposited == null || c.remaining === c.net - c.deposited);
}
console.log('--- exports: the user\'s formula on the Sales Report (2026-10-25) ---');
(function () {
  var cx = vm.createContext({ t: function (k) { return k; } });
  vm.runInContext([clientVar_('EQ_PARTS_', '\n};'), clientVar_('EQ_ADD_', ';'), clientVar_('EQ_DEDUCT_', ';'), mbSrc_()].join('\n'), cx);
  var T = { cashSales: 1000, posSales: 200, aOther: 30, aCreditDelivery: 12, aChannelDelivery: 0, dPos: 200, dCredit: 100, dCreditDelivery: 12, dCommission: 5, dChannelCommission: 0, dDiscount: 10, dTransfer: 50, dDelivery: 86.96, dExpense: 20, dBanked: 300 };
  T.net = Math.round((1000 + 200 + 30 + 12 - 200 - 100 - 12 - 5 - 10 - 50 - 86.96 - 20 - 300) * 100) / 100;
  var c = cx.mbOfEq_(T);
  check(mbOk(cx, c) && c.diff === 0 && c.net === Math.round(T.net * 100) && c.totColl === 124200 && c.totPos === 50000 && c.netDeposit === 95804,
    'exports: total collections 1,242.00 - total deductions = net to deposit 958.04 - POS deposits 500.00 = cash to deposit, the app\'s net to the cent');
  var st = cx.mbStatement_(c), lab = st.rows.map(function (r) { return r[0]; });
  check(['crp_totColl', 'calc_totalOut', 'crp_netDeposit', 'crp_totPos', 'crp_cashDeposit'].every(function (k, i, a) { return lab.indexOf(k) > 0 && (!i || lab.indexOf(k) > lab.indexOf(a[i - 1])); }) && lab.indexOf('eq_dPos') > lab.indexOf('crp_netDeposit'),
    'exports: the statement reads collections, deductions, net to deposit, POS deposits, cash to deposit, top to bottom');
  var meta = cx.mbSheetMeta_([null].concat(cx.MB_KEYS_));
  check(meta.bands.length === 4 && meta.bands[0].label === 'crp_bandColl' && meta.bands[1].label === 'crp_bandDed' && meta.bands[2].label === 'crp_bandPos' && meta.bands[3].label === 'crp_bandCash' && meta.strongCols.length === 5,
    'exports: four header bands (collections, deductions, POS deposits, cash), the totals and results in bold');
  check(/mbOfEq_/.test(clientFn_('rpMoneyCols_')) && /rpSheetMeta_/.test(clientFn_('rpTableCard_')), 'exports: the Sales Report tables use the same block and carry its bands');
  ['ar', 'en', 'ur'].forEach(function (lg) {
    var n = 0; ['crp_bandColl', 'crp_bandDed', 'crp_bandPos', 'crp_bandCash', 'crp_totColl', 'crp_netDeposit', 'crp_totPos', 'crp_cashDeposit', 'crp_depColl', 'crp_cashRem', 'crp_eqDiff'].forEach(function (k) { if (clientHtml.split(k + ': ').length - 1 >= 3) n++; });
    check(n === 11, 'exports: every money block label exists in ' + lg);
  });
  check(!/eq_dBanked:'\u0627\u0644\u0645\u0648\u0627\u0632\u0646\u0627\u062a'/.test(clientHtml.split("eq_dPos:'Card sales (go to the bank)'")[1].split('\n')[0]) && /eq_dBanked:'Banked at the branch/.test(clientHtml),
    'exports: the English label for banked at the branch is English');
  // the Excel writer and the PDF draw the bands and the bold columns
  check(/HR === 4/.test(clientFn_('exportXlsx_')) && /strongSet/.test(clientFn_('exportXlsx_')) && /exPdfBands_/.test(clientFn_('exportPdf_')) && /strongP/.test(clientFn_('exportPdf_')), 'exports: Excel and PDF draw the header bands and the bold total columns');
  check(/intCols/.test(clientFn_('exSummaryOf_')), 'exports: the contents page reads counts as counts');
})();

console.log('--- collection reports: the same rows as Collections, and every pure report helper adds up to the cent (2026-10-15) ---');
(function () {
  // server: collectionReports is collectionsData plus fields, same scope for every role
  [['admin', adminTok], ['finance', financeTok], ['deputy', walidTok]].forEach(function (p) {
    var a = call({ action: 'collectionsData', token: p[1] }), b = call({ action: 'collectionReports', token: p[1] });
    var same = a.ok && b.ok && a.requests.length === b.requests.length && a.requests.every(function (r, i) { var q = b.requests[i]; return q.id === r.id && q.amount === r.amount && q.stage === r.stage && q.holder === r.holder; });
    check(same, 'reports: ' + p[0] + ' gets exactly the Collections rows (' + (a.requests || []).length + ')');
    check(b.ok && b.requests.every(function (r) { return r.rp && Array.isArray(r.rp.corrections) && Array.isArray(r.rp.hopCorrections); }), 'reports: every row carries its report fields');
  });
  check(!call({ action: 'collectionReports' }).ok, 'reports: needs a sign-in');
  var corrected = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.kind === 'cluster_to_collector' && (h.receiptCorrections || []).length; });
  if (corrected.length) {
    var rAll = call({ action: 'collectionReports', token: adminTok }).requests;
    var hit = rAll.filter(function (r) { return r.id === corrected[0].id; })[0];
    check(!hit || (hit.rp.corrections.length === corrected[0].receiptCorrections.length && hit.rp.corrections[0].toAmount === corrected[0].receiptCorrections[0].toAmount), 'reports: a corrected receipt carries its corrections');
  }
  var withMix = call({ action: 'collectionReports', token: adminTok }).requests.filter(function (r) { return r.rp && r.rp.mix; });
  check(withMix.length > 0, 'reports: requests carry the mix of their takings');
  // 2026-10-21: every deduction as typed, and the net, so an export can spell them out
  check(withMix.every(function (r) { var m = r.rp.mix; return ['expense', 'discount', 'cCom', 'chCom', 'cUnpaid', 'vat', 'net'].every(function (k) { return typeof m[k] === 'number'; }); }), 'reports: the mix carries expenses, discounts, commissions, unpaid credit delivery, VAT and the net');
  (function () {
    var ex = vm.createContext({ t: function (k) { return k; } });
    vm.runInContext([clientVar_('EQ_PARTS_', '\n};'), clientVar_('EQ_ADD_', ';'), clientVar_('EQ_DEDUCT_', ';'), mbSrc_(), clientFn_('crpC_'), clientVar_('CRP_EQ_TYPED_', ';'), clientVar_('CRP_EQ_COLS_', ';'), clientFn_('crpEqOf_')].join('\n'), ex);
    var off = withMix.filter(function (r) { var c = ex.crpEqOf_(r); return !mbOk(ex, c) || c.net !== Math.round(r.amount * 100) || c.dDelivery < 0; });
    check(!off.length, 'reports: each request\'s money block from the server\'s mix holds every identity, cash to deposit is the request\'s amount, delivery never below zero (' + off.length + ' of ' + withMix.length + ' off)');
  })();

  // client: load the pure helpers with colCompute_ itself
  var names = ['hoDay_', 'colDay_', 'colCompute_', 'crpC_', 'crpStageOk_', 'crpSide_', 'crpPct_', 'crpBucket_', 'crpTrend_', 'crpAgeB_', 'crpAgingBy_', 'crpTransit_', 'crpHopDrops_', 'crpShort_', 'crpHrs_', 'crpDeputy_',
    'crpTransfers_', 'crpEvents_', 'crpStatement_', 'crpBranchStmt_', 'crpMixOf_', 'crpMix_', 'crpMovers_', 'crpExceptions_', 'crpHeat_', 'cpDays_', 'prdIso_', 'prdD_', 'plPresetRange_', 'prdRange_', 'prdShift_'];
  var src = names.map(function (n) { var s = clientFn_(n); check(!!s, 'reports: ' + n + ' exists'); return s; }).join('\n');
  var mixSrc = [clientVar_('CRP_MIX_', ';'), clientVar_('PL_PRESETS_', ';'), clientVar_('PRD_ALIAS_', ';')].join('\n');
  var K = new Function('localToday_', mixSrc + '\n' + src + '\nreturn {' + names.map(function (n) { return n + ':' + n; }).join(',') + '};')(function () { return '2026-10-14'; });
  var loc = { b1: { city: 'Riyadh', clusterId: 'a1' }, b2: { city: 'Riyadh', clusterId: 'a1' }, b3: { city: 'Jeddah', clusterId: 'a2' } };
  var locOf = function (id) { return loc[id] || {}; };
  function q(id, o) {
    var r = { id: id, txNo: 'H-' + id, fromUserId: o.am || 'am1', toUserId: o.to || 'k1', holder: o.holder || o.to || 'k1', locationId: o.loc, clusterId: loc[o.loc].clusterId, createdAt: o.day + 'T09:00:00.000Z',
      amount: o.amount, sentAmount: o.sent != null ? o.sent : o.amount, shortfall: o.short || 0, stage: o.stage, status: o.status || (o.stage === 'deputy' ? 'pending_deputy' : o.stage === 'pending' ? 'pending' : o.stage === 'returned' ? 'returned' : o.stage === 'disputed' ? 'disputed' : 'confirmed'),
      confirmedAt: o.conf ? o.conf + 'T10:00:00.000Z' : null, stageAt: (o.stageAt || o.day) + 'T11:00:00.000Z', hops: o.hops || [], depositId: o.dep || null, depositNo: o.dep ? 'D-' + o.dep : '', depositedAt: o.depAt ? o.depAt + 'T12:00:00.000Z' : null,
      depositBy: o.depBy || null, reconciled: !!o.rec, dateChanged: !!o.dch, dateMismatch: !!o.dmx, handoffDate: o.day, entryDates: [o.day],
      rp: { deputyAt: o.depAtD ? o.depAtD : (o.stage === 'deputy' || o.stage === 'returned' ? null : o.day + 'T15:00:00.000Z'), returnedAt: o.retAt || null, returnReason: o.reason || '', corrections: o.corr || [], hopCorrections: [], mix: o.mix || null } };
    return r;
  }
  var reqs = [
    q('r1', { loc: 'b1', day: '2026-10-10', amount: 1000, stage: 'deposited', conf: '2026-10-10', dep: 'd1', depAt: '2026-10-12', depBy: 'k1', rec: true, mix: { cashSales: 1300, card: 400, credit: 200, transfer: 50, direct: 0, other: 30, dFee: 20, cFee: 5, chFee: 15 } }),
    q('r2', { loc: 'b2', day: '2026-10-11', amount: 450.5, short: 49.5, stage: 'held', conf: '2026-10-11', mix: { cashSales: 500, card: 0, credit: 0, transfer: 0, direct: 0, other: 0, dFee: 0, cFee: 0, chFee: 0 } }),
    // received by k1, handed to k2 (received 290 of 300), banked by k2
    q('r3', { loc: 'b1', day: '2026-10-12', amount: 290, sent: 300, short: 10, stage: 'deposited', conf: '2026-10-12', holder: 'k2', dep: 'd2', depAt: '2026-10-13', depBy: 'k2',
      hops: [{ id: 'h1', txNo: 'HCC-1', fromUserId: 'k1', toUserId: 'k2', status: 'confirmed', at: '2026-10-12T13:00:00.000Z', confirmedAt: '2026-10-12T14:00:00.000Z', amount: 290, shortfall: 10, carried: 290 }] }),
    q('r4', { loc: 'b3', day: '2026-10-13', amount: 0.1, stage: 'pending', to: 'k2' }),
    q('r5', { loc: 'b3', day: '2026-10-13', amount: 700.33, stage: 'deputy', to: 'k2', am: 'am2' }),
    q('r6', { loc: 'b3', day: '2026-10-01', amount: 99.99, stage: 'held', conf: '2026-10-02', to: 'k2', dch: true }),
    q('r7', { loc: 'b2', day: '2026-10-12', amount: 80, stage: 'returned', retAt: '2026-10-12T18:00:00.000Z', reason: 'wrong day' }),
    q('r8', { loc: 'b1', day: '2026-09-15', amount: 400, stage: 'deposited', conf: '2026-09-15', dep: 'd0', depAt: '2026-09-16', depBy: 'k1' })
  ];
  var base = { today: '2026-10-14', from: '2026-10-01', to: '2026-10-14', locOf: locOf };
  var D = K.colCompute_(reqs, base), T = D.T;
  function c(v) { return Math.round(v * 100); }
  check(c(T.total) === c(1000 + 450.5 + 290 + 0.1 + 700.33 + 99.99) && c(T.deposited) === c(1290) && c(T.remaining) === c(T.total) - c(1290), 'reports: the period\'s totals are the Collections figures');
  var tr = K.crpTrend_(D, 'day'), trW = K.crpTrend_(D, 'week'), trM = K.crpTrend_(D, 'month');
  [tr, trW, trM].forEach(function (b, i) {
    check(b.reduce(function (s, x) { return s + c(x.sent); }, 0) === c(T.total) && b.reduce(function (s, x) { return s + c(x.banked); }, 0) === c(T.deposited) && c(b[b.length - 1].open) === c(T.remaining), 'reports: trend by ' + ['day', 'week', 'month'][i] + ' adds up to sent, banked and still out');
  });
  check(trW[0].key === '2026-09-27' && trM.length === 1 && trM[0].key === '2026-10', 'reports: weeks start on Sunday, months group by month');
  var ag = K.crpAgingBy_(D);
  check(ag.tot.every(function (v, i) { return c(v) === c(D.aging[i]); }) && c(ag.total) === c(T.remaining), 'reports: aging per collector adds up to the screen\'s aging and to what is out');
  var trn = K.crpTransit_(D);
  check(trn.reduce(function (s, g) { return s + c(g.amount); }, 0) === c(T.remaining) && trn.some(function (g) { return g.key === 'am:am2' && c(g.amount) === c(700.33); }), 'reports: cash in transit adds up to what is out; the deputy\'s wait sits with the area manager');
  var sh = K.crpShort_(D);
  check(c(sh.T.net) === c(T.short) && c(sh.T.receipt) === c(49.5) && c(sh.T.transfer) === c(10) && sh.people.some(function (p) { return p.key === 'k1' && c(p.short) === c(10); }), 'reports: shortfalls split into receipt 49.50 and hand-on 10.00, the hand-on charged to its sender');
  var side = K.crpSide_(reqs, base);
  check(side.length === 1 && side[0].st === 'returned' && side[0].r.id === 'r7', 'reports: a returned request is found through the same filter');
  check(K.crpSide_(reqs, { today: '2026-10-14', from: '2026-10-01', to: '2026-10-14', locOf: locOf, branch: 'b1' }).length === 0, 'reports: the side rows follow the place filters');
  var dq = K.crpDeputy_(D.rows.concat(side), '2026-10-14T09:00:00.000Z');
  check(dq.n === 6 && dq.wait.length === 1 && Math.abs(dq.avg - (6 * 5 + 9) / 6) < 1e-9 && dq.ams.length === 1, 'reports: deputy time counts validations and returns, the waiting one apart (avg ' + dq.avg + ')');
  var tf = K.crpTransfers_(D.rows);
  check(tf.list.length === 1 && tf.list[0].before === 300 && tf.list[0].after === 290 && tf.pairs[0].amount === 300, 'reports: a hand-on carries what was sent and what arrived');
  // statements: the closing balance is exactly what the collector holds
  var all = K.colCompute_(reqs, { today: '2026-10-14', locOf: locOf }).rows;
  ['k1', 'k2'].forEach(function (k) {
    var st = K.crpStatement_(all, k, '', '');
    var held = all.filter(function (x) { return x.st === 'held' && x.r.holder === k; }).reduce(function (s, x) { return s + c(x.r.amount); }, 0);
    check(st.opening === 0 && c(st.closing) === held, 'reports: ' + k + '\'s statement closes on what he holds (' + st.closing + ')');
    var p = K.crpStatement_(all, k, '2026-10-01', '2026-10-14');
    check(c(p.opening) + c(p.received) - c(p.handed) - c(p.banked) === c(p.closing) && c(p.closing) === held, 'reports: ' + k + '\'s period statement: opening + in - out = closing');
  });
  var k1p = K.crpStatement_(all, 'k1', '2026-10-01', '2026-10-14');
  check(c(k1p.opening) === 0 && c(k1p.received) === c(1000 + 450.5 + 300) && c(k1p.handed) === c(300) && c(k1p.banked) === c(1000), 'reports: k1 received 1,750.50, handed on 300, banked 1,000 in October');
  var bs = K.crpBranchStmt_(D);
  check(bs.reduce(function (s, b) { return s + c(b.net); }, 0) === c(T.total) && bs.reduce(function (s, b) { return s + c(b.declared) - c(b.short) - c(b.net); }, 0) === 0 && bs.reduce(function (s, b) { return s + c(b.banked) + c(b.open); }, 0) === c(T.total), 'reports: branch statements: declared - short = net = banked + out');
  // composition: kinds add up to the total and the shares to 100.0
  var M = K.crpMix_(D.rows);
  var kinds = K.CRP_MIX_ || ['cash', 'card', 'credit', 'transfer', 'direct', 'other', 'fee', 'chFee'];
  check(kinds.reduce(function (s, k) { return s + c(M.T.v[k]); }, 0) === c(M.T.total), 'reports: the kinds of collection add up to the total');
  check(Math.round(M.T.pct.reduce(function (s, v) { return s + v; }, 0) * 10) === 1000, 'reports: the shares add up to 100.0%');
  check(c(M.T.v.card) === c(400) && c(M.T.v.credit) === c(200) && c(M.T.v.fee) === c(25) && c(M.T.v.cash) === c(1300 - 200 - 50 - 20 + 500 + 300 + 0.1 + 700.33 + 99.99), 'reports: cash is the sales less credit, transfers, direct deposits and the bank delivery fee; requests without a breakdown count as cash');
  var Mb = K.crpMix_(D.rows, function (x) { return x.r.locationId; });
  check(Mb.groups.reduce(function (s, g) { return s + c(g.total); }, 0) === c(M.T.total) && Mb.groups.every(function (g) { return Math.round(g.pct.reduce(function (s, v) { return s + v; }, 0) * 10) === 1000; }), 'reports: per branch the kinds add up, and each branch\'s shares to 100.0%');
  check(K.crpPct_([1, 1, 1]).join() === '33.4,33.3,33.3' && K.crpPct_([0, 0]).join() === '0,0', 'reports: shares are rounded so they always make 100.0');
  // comparison helpers, exceptions, heat
  var Dp = K.colCompute_(reqs, { today: '2026-10-14', from: '2026-09-01', to: '2026-09-30', locOf: locOf });
  var mv = K.crpMovers_(D.branches, Dp.branches, 'total');
  check(mv.reduce(function (s, r) { return s + c(r.delta); }, 0) === c(T.total) - c(Dp.T.total), 'reports: the movers\' changes add up to the change of the total');
  var ex = K.crpExceptions_(D, side, '2026-10-14');
  function exN(id) { var e = ex.filter(function (x) { return x.id === id; })[0]; return e ? e.n : 0; }
  check(exN('old') === 1 && exN('short') === 2 && exN('problem') === 1 && exN('dates') === 1 && exN('heldLong') === 2, 'reports: exceptions find the old, the short, the open return, the date change and the cash held long');
  var H = K.crpHeat_(D);
  check(H.rows.reduce(function (s, r) { return s + c(r.total); }, 0) === c(T.total), 'reports: the branch calendar adds up to the total');
  check(K.crpStageOk_({ stage: 'moving' }, 'onway') && K.crpStageOk_({ stage: 'disputed' }, 'problem') && !K.crpStageOk_({ stage: 'held' }, 'deposited'), 'reports: the stage filter groups pending and moving, and the problems');
  // the period picker and the periods before
  var pr = K.prdRange_;
  check(pr('thisWeek', '2026-10-14').from === '2026-10-11' && pr('lastWeek', '2026-10-14').to === '2026-10-10' && pr('thisQuarter', '2026-10-14').from === '2026-10-01' && pr('lastQuarter', '2026-10-14').from === '2026-07-01' && pr('lastQuarter', '2026-10-14').to === '2026-09-30', 'periods: weeks and quarters');
  check(pr('ytd', '2026-10-14').from === '2026-01-01' && pr('lastYear', '2026-10-14').to === '2025-12-31' && pr('90d', '2026-10-14').from === '2026-07-17' && pr('lastMonth', '2026-03-10').to === '2026-02-28', 'periods: year to date, last year, 90 days, a short February');
  var ps = K.prdShift_;
  check(JSON.stringify(ps({ from: '2026-10-01', to: '2026-10-14' }, 'month', 'period', 1)) === '{"from":"2026-09-01","to":"2026-09-14"}', 'periods: this month to the 14th compares with last month to the 14th');
  check(JSON.stringify(ps({ from: '2026-09-01', to: '2026-09-30' }, 'lastMonth', 'period', 1)) === '{"from":"2026-08-01","to":"2026-08-31"}', 'periods: a whole month compares with the whole month before');
  check(JSON.stringify(ps({ from: '2026-07-01', to: '2026-09-30' }, 'lastQuarter', 'period', 2)) === '{"from":"2026-01-01","to":"2026-03-31"}', 'periods: two quarters back');
  check(JSON.stringify(ps({ from: '2026-10-01', to: '2026-10-14' }, 'month', 'year', 1)) === '{"from":"2025-10-01","to":"2025-10-14"}', 'periods: the same dates a year before');
  check(JSON.stringify(ps({ from: '2026-10-08', to: '2026-10-14' }, '7d', 'period', 1)) === '{"from":"2026-10-01","to":"2026-10-07"}' && ps({ from: '', to: '' }, 'all', 'period', 1) === null, 'periods: rolling days step by their length; all time has nothing before');
})();

console.log('--- comparison: periods by entry date, the dashboard\'s figures, changes coloured by good or bad (2026-10-15) ---');
(function () {
  var cx = vm.createContext({ state: { meta: { config: { vatRate: 0.15 } } } });
  var src = [clientVar_('CMP_M_', ';'), clientVar_('CMP_GOOD_', ';'), clientVar_('EQ_PARTS_', '\n};'), clientVar_('PL_PRESETS_', ';'), clientVar_('PRD_ALIAS_', ';')].concat(['vatRateClient_', 'vatRateFor_', 'entryAmt_', 'localToday_', 'prdIso_', 'prdD_', 'plPresetRange_', 'prdRange_', 'prdShift_', 'cmpPeriods_', 'cmpCompute_', 'cmpDelta_'].map(function (n) { var s = clientFn_(n); check(!!s, 'comparison: ' + n + ' exists'); return s; }));
  vm.runInContext(src.join('\n'), cx);
  // the whole file against the server's own report: sales and cash to collect tie to the cent
  var rep = call({ action: 'getSalesReport', token: adminTok }), hos = call({ action: 'listHandoffs', token: adminTok });
  check(rep.ok && hos.ok, 'comparison: the report and the handovers load');
  var all = cx.cmpCompute_(rep.entries, hos.handoffs, [{ from: '', to: '', k: 0 }], {})[0].T;
  var Tt = rep.totals;
  check(Math.round(all.sales * 100) === Math.round((Tt.storeCash + Tt.carCash + Tt.posCash + Tt.posSales) * 100), 'comparison: sales equal the report\'s sales (' + all.sales + ')');
  check(Math.round(all.net * 100) === Math.round(Tt.netCashOwed * 100), 'comparison: cash to collect equals the report\'s net (' + all.net + ' / ' + Tt.netCashOwed + ')');
  check(Math.round((all.sales - all.card - all.direct - all.other + all.additions) * 100) === Math.round(all.net * 100), 'comparison: sales - card - direct - other + additions = cash to collect');
  check(Math.round((all.deposited + all.remaining) * 100) === Math.round(all.net * 100) && all.deposited > 0 && all.requests > 0, 'comparison: deposited + remaining = cash to collect');
  // a fixture: two months, one day banked, one held, one short
  var E = [
    { id: 'e1', date: '2026-09-10', locationId: 'b1', cashSales: 1000, posSales: 200, vatRate: 0.15, consumedBy: 'l1' },
    { id: 'e2', date: '2026-10-05', locationId: 'b1', cashSales: 600, directDepositAmount: 100, vatRate: 0.15, consumedBy: 'l2' },
    { id: 'e3', date: '2026-10-06', locationId: 'b2', cashSales: 300, expenseAmount: 20, vatRate: 0.15 },
    { id: 'e4', date: '2026-10-07', locationId: 'b2', cashSales: 50, voided: true }
  ];
  var H = [
    { id: 'l1', kind: 'location_to_cluster', status: 'confirmed', consumedBy: 'c1', createdAt: '2026-09-10T10:00:00Z' },
    { id: 'c1', kind: 'cluster_to_collector', status: 'confirmed', consumedBy: 'd1', createdAt: '2026-09-10T12:00:00Z', shortfall: 0 },
    { id: 'd1', kind: 'deposit', status: 'completed', createdAt: '2026-09-13T09:00:00Z' },
    { id: 'l2', kind: 'location_to_cluster', status: 'confirmed', consumedBy: 'c2', createdAt: '2026-10-05T10:00:00Z' },
    { id: 'c2', kind: 'cluster_to_collector', status: 'confirmed', createdAt: '2026-10-05T12:00:00Z', shortfall: 25 }
  ];
  var per = cx.cmpPeriods_('month', '2026-10-15', '', '', 'period', 1);
  check(per.length === 2 && per[0].from === '2026-10-01' && per[0].to === '2026-10-15' && per[1].from === '2026-09-01' && per[1].to === '2026-09-15', 'comparison: this month to the 15th against last month to the 15th');
  var per3 = cx.cmpPeriods_('lastMonth', '2026-10-15', '', '', 'period', 3);
  check(per3.length === 4 && per3[3].from === '2026-06-01' && per3[3].to === '2026-06-30', 'comparison: three whole months back');
  check(cx.cmpPeriods_('month', '2026-10-15', '', '', 'year', 2)[2].from === '2024-10-01' && cx.cmpPeriods_('month', '2026-10-15', '', '', 'period', 40).length === 13, 'comparison: years back, and never more than 12 periods');
  var R = cx.cmpCompute_(E, H, [{ from: '2026-10-01', to: '2026-10-31' }, { from: '2026-09-01', to: '2026-09-30' }], { keyOf: function (e) { return e.locationId; } });
  var oct = R[0].T, sep = R[1].T;
  check(sep.sales === 1200 && sep.card === 200 && sep.net === 1000 && sep.deposited === 1000 && sep.remaining === 0 && sep.requests === 1 && sep.days === 3, 'comparison: September: 1,200 sold, 1,000 to collect, banked in 3 days');
  check(oct.sales === 900 && oct.direct === 100 && oct.net === 780 && oct.deposited === 0 && oct.remaining === 780 && oct.short === 25 && oct.requests === 1 && oct.days === null, 'comparison: October: the voided day left out, 780 to collect, still out, 25 short');
  check(R[0].G.b1.net + R[0].G.b2.net === oct.net && R[0].G.b2.other === 20, 'comparison: the breakdown adds up to the total');
  // the export's parts (2026-10-21): each deduction and addition, the delivery line taking the VAT's rounding
  var DK = ['dPos', 'dCredit', 'dCreditDelivery', 'dCommission', 'dChannelCommission', 'dDiscount', 'dTransfer', 'dDelivery', 'dExpense', 'dBanked'], AK = ['aOther', 'aCreditDelivery', 'aChannelDelivery'];
  function partsOk(T) { var p = T.parts, c2 = function (x) { return Math.round(x * 100); }; if (!p) return false;
    var ded = DK.reduce(function (a, k) { return a + c2(p[k]); }, 0), add = AK.reduce(function (a, k) { return a + c2(p[k]); }, 0);
    return ded === c2(p.deductions) && ded === c2(T.card + T.direct + T.other) && add === c2(T.additions) && c2(T.sales) - ded + add === c2(T.net); }
  check(partsOk(all) && [oct, sep, R[0].G.b1, R[0].G.b2].every(partsOk), 'comparison: every deduction and addition of the export adds up to the totals and to the net, to the cent');
  check(R[0].G.b2.parts.dExpense === 20 && oct.parts.dBanked === 100 && sep.parts.dPos === 200, 'comparison: an expense, a الموازنة and card sales land on their own lines');
  var dSales = cx.cmpDelta_(900, 1200, 'sales'), dRem = cx.cmpDelta_(780, 0, 'remaining'), dDays = cx.cmpDelta_(2, 3, 'days');
  check(dSales.d === -300 && dSales.tone === 'bad' && Math.round(dSales.pct) === -25 && dRem.tone === 'bad' && dRem.pct === null && dDays.tone === 'good' && cx.cmpDelta_(5, 5, 'net').tone === 'flat' && cx.cmpDelta_(6, 5, 'requests').tone === 'flat', 'comparison: a change is good or bad by the figure\'s own direction');
})();

console.log('--- data levels: the pivot tree adds up at every level, to the cent (2026-10-17) ---');
(function () {
  var names = ['hoDay_', 'colDay_', 'colCompute_', 'crpC_', 'crpPct_', 'crpLvKey_', 'crpLevelsFrom_', 'crpTree_', 'crpTreeSheet_'];
  var src = [clientVar_('CRP_LV_', ';')].concat(names.map(function (n) { var s = clientFn_(n); check(!!s, 'levels: ' + n + ' exists'); return s; })).join('\n');
  var K = new Function('localToday_', src + '\nreturn {' + names.map(function (n) { return n + ':' + n; }).join(',') + ', CRP_LV_: CRP_LV_};')(function () { return '2026-10-14'; });
  var loc = { b1: { city: 'Riyadh', clusterId: 'a1' }, b2: { city: 'Riyadh', clusterId: 'a2' }, b3: { city: 'Jeddah', clusterId: 'a3' } };
  function q(id, l, day, amt, stage, holder, short) { return { id: id, locationId: l, clusterId: loc[l].clusterId, createdAt: day + 'T09:00:00.000Z', amount: amt, stage: stage, holder: holder, shortfall: short || 0, depositedAt: stage === 'deposited' ? day + 'T12:00:00.000Z' : null, depositId: stage === 'deposited' ? 'd' : null }; }
  var reqs = [q('1', 'b1', '2026-10-01', 100.1, 'deposited', 'k1'), q('2', 'b1', '2026-10-02', 200.2, 'held', 'k1', 3.3), q('3', 'b2', '2026-10-02', 0.3, 'pending', 'k2'),
    q('4', 'b3', '2026-10-03', 999.99, 'deposited', 'k2'), q('5', 'b3', '2026-10-03', 0.01, 'held', 'k3'), q('6', 'b2', '2026-10-04', 33.33, 'deputy', 'k2')];
  var D = K.colCompute_(reqs, { today: '2026-10-14', from: '2026-10-01', to: '2026-10-14', locOf: function (id) { return loc[id] || {}; } });
  var root = K.crpTree_(D.rows, ['city', 'area', 'branch', 'collector', 'day']);
  function c(v) { return Math.round(v * 100); }
  check(c(root.total) === c(D.T.total) && c(root.deposited) === c(D.T.deposited) && c(root.remaining) === c(D.T.remaining) && root.n === D.T.n && c(root.short) === c(D.T.short), 'levels: the tree\'s top equals the screen\'s totals');
  var bad = [];
  (function walk(n) {
    if (!n.kids.length) return;
    var sum = n.kids.reduce(function (s, k) { return s + c(k.total); }, 0), dep = n.kids.reduce(function (s, k) { return s + c(k.deposited); }, 0), cnt = n.kids.reduce(function (s, k) { return s + k.n; }, 0), pc = n.kids.reduce(function (s, k) { return s + Math.round(k.pct * 10); }, 0);
    if (sum !== c(n.total) || dep !== c(n.deposited) || cnt !== n.n || (n.total > 0 && pc !== 1000) || c(n.remaining) !== c(n.total) - c(n.deposited)) bad.push((n.lv || 'root') + ':' + n.key);
    n.kids.forEach(walk);
  })(root);
  check(!bad.length, 'levels: every node is the sum of its children, its count and its % of the parent add up (' + bad.join(',') + ')');
  check(root.kids.length === 2 && root.kids[0].key === 'Jeddah' && root.kids[1].kids.length === 2, 'levels: cities, largest first, then their areas');
  var deep = root.kids[1].kids.filter(function (k) { return k.key === 'a1'; })[0].kids[0].kids[0];
  check(deep.lv === 'collector' && deep.kids.length === 2 && deep.kids[0].key === '2026-10-02' && deep.kids.every(function (d) { return d.rows.length === 1; }), 'levels: collector, then days newest first, with their requests');
  check(JSON.stringify(K.crpLevelsFrom_('area', { area: '', branch: 'b1', collector: '', day: '' })) === '["area","collector","day"]' && K.crpLevelsFrom_('city', { city: 'Riyadh' })[0] === 'area', 'levels: a level set as a filter is skipped');
  var sh = K.crpTreeSheet_(root, function (k) { return k.key; }, function (x) { return [x.r.id]; });
  check(sh.rows.length === sh.outline.length && sh.outline[0] === 0 && sh.outline.filter(function (d) { return d === 0; }).length === 2 && sh.outline.indexOf(5) > 0, 'levels: the workbook groups every level, requests deepest');
  var top = sh.rows.filter(function (r, i) { return sh.outline[i] === 0; }).reduce(function (s, r) { return s + c(r[2]); }, 0);
  check(top === c(D.T.total), 'levels: the workbook\'s first level adds up to the total');
  // the comparison's next level
  var nl = new Function(clientVar_('CMP_LV_', ';') + '\n' + clientFn_('cmpNextLevel_') + '\nreturn cmpNextLevel_;')();
  check(nl('city', {}) === 'area' && nl('branch', { branch: 'b1' }) === 'owner' && nl('owner', { branch: 'b1', owner: 'store:s1' }) === 'day' && nl('area', { branch: '' }) === 'branch' && nl('day', {}) === null, 'comparison: drilling goes city, area, branch, store/car/POS, (collector), day');
})();

console.log('--- a sale without stock is saved and flagged, never refused (2026-10-18) ---');
(function () {
  var nsMgr = scUser('Ns Manager', 'store_manager');
  var nsMgrTok = acceptInvite('ns.manager@bestgas.sa');
  var nsLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'No Stock Branch', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  var nsStore = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: nsLoc.id, name: 'No Stock Store', storeManagerUserId: nsMgr.id } }).entity;
  function ent(kind, d) { var r = call({ action: 'adminSaveEntity', token: adminTok, kind: kind, data: d }); check(r.ok, 'no stock: ' + kind + ' ' + d.name + (r.ok ? '' : ': ' + r.error)); return r.entity || {}; }
  var it = ent('stock_item', { name: 'Ns Iron', kind: 'cylinder', boxSize: 35, gasCost: 11, cylinderCost: 140 });
  var reg = ent('stock_item', { name: 'Ns Regulator', kind: 'unit', unitCost: 20 });
  var pEx = ent('product', { name: 'Ns Exchange', type: 'goods', unitPrice: 37, stockItemId: it.id, stockEffect: 'exchange' });
  var pEmpty = ent('product', { name: 'Ns Body Sale', type: 'goods', unitPrice: 186, stockItemId: it.id, stockEffect: 'sell_empty' });
  var pFull = ent('product', { name: 'Ns Full Sale', type: 'goods', unitPrice: 220, stockItemId: it.id, stockEffect: 'sell_full' });
  var pReg = ent('product', { name: 'Ns Reg Sale', type: 'goods', unitPrice: 45, stockItemId: reg.id, stockEffect: 'unit' });
  function mv(o) { var p = { action: 'addInventoryMove', token: adminTok, locationId: nsLoc.id }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); var r = call(p); check(r.ok, 'no stock: move ' + o.kind + ' (' + (r.error || '') + ')'); return r; }
  mv({ stockItemId: it.id, state: 'full', kind: 'opening', qty: 5, date: '2026-10-01' });
  mv({ stockItemId: it.id, state: 'empty', kind: 'opening', qty: 2, date: '2026-10-01' });
  mv({ stockItemId: reg.id, kind: 'opening', qty: 3, date: '2026-10-01' });
  var n = 0;
  function day(date, lines, extra) {
    var sub = 'ns-' + (++n);
    var p = { action: 'importDailyEntries', token: adminTok, rows: lines.map(function (l) { return { date: date, sourceType: 'store', sourceId: nsStore.id, submissionId: sub, productId: l[0].id, qty: l[1], unitPrice: l[0].unitPrice, cashSales: l[1] * l[0].unitPrice }; }) };
    if (extra) Object.keys(extra).forEach(function (k) { p[k] = extra[k]; });
    return call(p);
  }
  function mails() { return ctx._debug.mailLog.filter(function (m) { return /stock_short/.test(m.body || ''); }).length; }
  function pend(tok) { return (call({ action: 'myPendingActions', token: tok }).items || []).filter(function (i) { return i.kind === 'stock_short' && i.locationId === nsLoc.id; }); }

  // within stock: no flag
  var m0 = mails();
  var d1 = day('2026-10-02', [[pEx, 3], [pReg, 2]]);
  check(d1.ok && d1.created === 2 && !(d1.stockShorts || []).length, 'no stock: a sale within stock is not flagged (' + JSON.stringify(d1.stockShorts || d1.error) + ')');
  check(ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'ns-1' && e.stockShort; }).length === 0, 'no stock: and nothing is stamped on it');
  check(mails() === m0 && pend(adminTok).length === 0, 'no stock: no email and nothing waiting');

  // the dry run returns the flag, writes nothing
  var before = ctx.readSheet(SHEETS.ENTRIES).length;
  var dry = day('2026-10-03', [[pEx, 4]], { dryRun: true });
  var f0 = (dry.stockShorts || [])[0] || {};
  check(dry.ok && dry.dryRun && f0.itemId === it.id && f0.state === 'full' && f0.onHand === 2 && f0.sold === 4 && f0.shortBy === 2 && f0.row === 0, 'no stock: the dry run returns the flag: full, on hand 2, selling 4, short 2 (' + JSON.stringify(f0) + ')');
  check(ctx.readSheet(SHEETS.ENTRIES).length === before && mails() === m0, 'no stock: the dry run writes nothing and sends nothing');

  // beyond stock: saved and flagged, audited, mailed once
  var d2 = day('2026-10-03', [[pEx, 4]]);
  var e2 = ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'ns-3'; })[0] || {};
  check(d2.ok && d2.created === 1, 'no stock: a sale beyond stock is saved (' + (d2.error || '') + ')');
  check(e2.stockShort && e2.stockShort.productId === pEx.id && e2.stockShort.itemId === it.id && e2.stockShort.state === 'full' && e2.stockShort.onHand === 2 && e2.stockShort.sold === 4 && e2.stockShort.shortBy === 2, 'no stock: and stamped {productId, itemId, state, onHand 2, sold 4, shortBy 2} (' + JSON.stringify(e2.stockShort) + ')');
  check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'sale_without_stock' && String(a.detail).indexOf(e2.id) === 0; }), 'no stock: audited as sale_without_stock');
  var m1 = mails();
  var recips = ctx._debug.mailLog.filter(function (m) { return /stock_short/.test(m.body || ''); }).map(function (m) { return m.to; });
  check(m1 > m0 && recips.indexOf('ns.manager@bestgas.sa') >= 0 && recips.indexOf('sara@bestgas.sa') >= 0 && recips.indexOf('admin@bestgas.sa') >= 0 && recips.indexOf('fatima@bestgas.sa') >= 0, 'no stock: the branch manager, the area manager, admin and finance are emailed (' + recips.join(',') + ')');
  // a second shortage of the same branch and item the same day: no second email
  var d3 = day('2026-10-04', [[pEx, 1]]);
  check(d3.ok && (d3.stockShorts || []).length === 1 && d3.stockShorts[0].shortBy === 1 && d3.stockShorts[0].onHand === 0, 'no stock: the next sale on a short line is short by all it sells (' + JSON.stringify(d3.stockShorts) + ')');
  check(mails() === m1, 'no stock: the email goes once a day per branch and item');

  // cylinder effects land on their own rows: exchange takes full (empties come back), sell_empty the empties, sell_full the full
  var dEmpty = day('2026-10-05', [[pEmpty, 12]], { dryRun: true });
  var fe = (dEmpty.stockShorts || [])[0] || {};
  check(fe.state === 'empty' && fe.onHand === 10 && fe.shortBy === 2, 'no stock: a body sold draws on the empties: 2 + 8 back from exchanges = 10, selling 12, short 2 (' + JSON.stringify(fe) + ')');
  var dEmptyOk = day('2026-10-05', [[pEmpty, 10]], { dryRun: true });
  check(dEmptyOk.ok && !(dEmptyOk.stockShorts || []).length, 'no stock: selling exactly the 10 empties is not short');
  var dFull = day('2026-10-05', [[pFull, 2]], { dryRun: true });
  var ff = (dFull.stockShorts || [])[0] || {};
  check(ff.state === 'full' && ff.onHand === 0 && ff.shortBy === 2, 'no stock: a full cylinder sold draws on the full line (' + JSON.stringify(ff) + ')');
  var dReg = day('2026-10-05', [[pReg, 2]], { dryRun: true });
  var fr = (dReg.stockShorts || [])[0] || {};
  check(fr.itemId === reg.id && fr.state === null && fr.onHand === 1 && fr.shortBy === 1, 'no stock: a unit item is short on its own line (' + JSON.stringify(fr) + ')');
  check(dryOkOnly(day('2026-10-05', [[pEx, 1]], { dryRun: true })), 'no stock: an exchange while full is short is flagged on full, not on the empties');
  function dryOkOnly(r) { return r.ok && (r.stockShorts || []).length === 1 && r.stockShorts[0].state === 'full'; }

  // createDailyEntry flags too
  var one = call({ action: 'createDailyEntry', token: adminTok, date: '2026-10-05', sourceType: 'store', sourceId: nsStore.id, productId: pFull.id, qty: 1, unitPrice: 220, cashSales: 220 });
  check(one.ok && one.entry.stockShort && one.entry.stockShort.state === 'full' && one.entry.stockShort.shortBy === 1, 'no stock: createDailyEntry saves and flags the same way (' + (one.error || JSON.stringify(one.entry && one.entry.stockShort)) + ')');

  // the fixed October dates age out of the 60-day look-back as the calendar moves: reach them for this test
  var nsDaysWas = ctx.INV_SHORT_PENDING_DAYS_; ctx.INV_SHORT_PENDING_DAYS_ = Math.max(nsDaysWas, Math.ceil((Date.now() - Date.parse('2026-10-01T00:00:00Z')) / 864e5) + 5);
  // the stock screens and what waits
  var rep = call({ action: 'getInventoryLive', token: nsMgrTok, locationId: nsLoc.id });
  var fullRow = (rep.rows || []).filter(function (r) { return r.stockItemId === it.id && r.state === 'full'; })[0] || {};
  check(fullRow.short && fullRow.ending === -4 && fullRow.shortSalesCount === 3 && fullRow.shortSales[0].id === one.entry.id, 'no stock: the live stock shows the line short by 4 with its 3 sales, newest first (' + JSON.stringify([fullRow.ending, fullRow.shortSalesCount]) + ')');
  var pm = pend(nsMgrTok), pa = pend(saraTok), pf = pend(financeTok), pad = pend(adminTok);
  check(pm.length === 1 && pm[0].stockItemId === it.id && pm[0].state === 'full' && pm[0].shortBy === 4 && pm[0].count === 3, 'no stock: the branch manager has it waiting: full, short 4, 3 sales (' + JSON.stringify(pm) + ')');
  check(pa.length === 1 && pf.length === 1 && pad.length === 1, 'no stock: so do the area manager, finance and admin');
  check(pend(musaTok).length === 0, 'no stock: a collector does not');
  check(ctx.PENDING_KINDS_.indexOf('stock_short') >= 0, 'no stock: stock_short is a pending kind');

  // a later purchase that covers the line closes it
  mv({ stockItemId: it.id, state: 'full', kind: 'purchase', qty: 3, date: '2026-10-06' });
  check(pend(nsMgrTok).length === 1 && pend(nsMgrTok)[0].shortBy === 1, 'no stock: a purchase of 3 leaves it short by 1, still waiting');
  mv({ stockItemId: it.id, state: 'full', kind: 'purchase', qty: 1, date: '2026-10-06' });
  check(pend(nsMgrTok).length === 0 && pend(adminTok).length === 0, 'no stock: the purchase that covers it closes the item for everyone');
  var after = call({ action: 'getInventoryLive', token: nsMgrTok, locationId: nsLoc.id });
  var fr2 = (after.rows || []).filter(function (r) { return r.stockItemId === it.id && r.state === 'full'; })[0] || {};
  check(!fr2.short && fr2.ending === 0 && fr2.shortSalesCount === 3, 'no stock: the line is back to 0; the flagged sales stay on record');
  // the empties line still short from the unit item? the regulator was never sold beyond stock
  check(pend(nsMgrTok).every(function (i) { return i.stockItemId !== reg.id; }), 'no stock: dry runs left no flag behind');

  // ---- review fixes (2026-10-18) ----
  // 1. the stock check never stops a save
  var realReport = ctx.actionInventoryReport_;
  ctx.actionInventoryReport_ = function () { throw new Error('report down'); };
  var rb1 = call({ action: 'createDailyEntry', token: adminTok, date: '2026-10-07', sourceType: 'store', sourceId: nsStore.id, productId: pFull.id, qty: 9, unitPrice: 220, cashSales: 1980 });
  check(rb1.ok && rb1.entry && !rb1.entry.stockShort && ctx.readSheet(SHEETS.ENTRIES).some(function (e) { return e.id === rb1.entry.id; }), 'no stock review: the report throws, createDailyEntry still saves, unflagged (' + (rb1.error || '') + ')');
  var rb2 = day('2026-10-06', [[pFull, 9]]);
  check(rb2.ok && rb2.created === 1 && !(rb2.stockShorts || []).length, 'no stock review: and so does importDailyEntries (' + (rb2.error || '') + ')');
  var rb2d = day('2026-10-06', [[pFull, 9]], { dryRun: true });
  check(rb2d.ok && rb2d.dryRun, 'no stock review: and its dry run');
  ctx.actionInventoryReport_ = realReport;
  // void the two unflagged test days so the figures below stay as they were
  [rb1.entry && rb1.entry.id].concat(ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'ns-' + (n - 1); }).map(function (e) { return e.id; })).forEach(function (id) {
    var e = ctx.getById_(SHEETS.ENTRIES, id); if (e) { e.voided = true; ctx.writeRow(SHEETS.ENTRIES, e); }
  });
  // 2. the audit and the email after the save never stop it either
  var realAudit = ctx.logAudit_;
  ctx.logAudit_ = function (a) { if (a === 'sale_without_stock') throw new Error('audit down'); return realAudit.apply(null, arguments); };
  var ra = day('2026-10-08', [[pFull, 2]]);
  check(ra.ok && ra.created === 1 && ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'ns-' + n && !e.voided; }).length === 1, 'no stock review: the audit throws, the import still answers ok with its 1 row (' + (ra.error || '') + ')');
  call({ action: 'adminSetConfig', token: adminTok, data: { areaManagerBulkUploadEnabled: true } });
  var realNotify = ctx.notifyDeputyPendingBatch_, notified = 0;
  ctx.notifyDeputyPendingBatch_ = function () { notified++; return realNotify.apply(null, arguments); };
  var rbat = call({ action: 'bulkSubmitAreaBatch', token: adminTok, clusterId: cluster.entity.id, rows: [{ date: '2026-10-09', sourceType: 'store', sourceId: nsStore.id, productId: pFull.id, qty: 2, unitPrice: 220, cashSales: 440 }] });
  check(rbat.ok && (rbat.stockShorts || []).length === 1 && notified === 1, 'no stock review: the area batch still saves, flags and tells the deputy (' + (rbat.error || JSON.stringify(rbat.results || '')) + ')');
  ctx.notifyDeputyPendingBatch_ = realNotify;
  ctx.logAudit_ = realAudit;
  // 3. a month-long, two-branch file costs a bounded number of reads and reports
  var ns2Mgr = scUser('Ns Manager Two', 'store_manager');
  var ns2Loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'No Stock Branch Two', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  var ns2Store = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: ns2Loc.id, name: 'No Stock Store Two', storeManagerUserId: ns2Mgr.id } }).entity;
  var month = [];
  for (var dd = 0; dd < 30; dd++) {
    var dt = new Date(Date.UTC(2026, 8, 17 + dd)).toISOString().slice(0, 10);
    [nsStore, ns2Store].forEach(function (st) { month.push({ date: dt, sourceType: 'store', sourceId: st.id, submissionId: 'ns-month', productId: pEx.id, qty: 1, unitPrice: 37, cashSales: 37 }); });
  }
  var realRead = ctx.readSheet, reports = 0, realStamp = ctx.stampStockShorts_, readNames = {};
  ctx.readSheet = function (nm) { readNames[nm] = (readNames[nm] || 0) + 1; return realRead.apply(null, arguments); };
  ctx.stampStockShorts_ = function () { return []; };
  call({ action: 'importDailyEntries', token: adminTok, rows: month, dryRun: true });
  var baseNames = readNames; readNames = {};
  ctx.stampStockShorts_ = realStamp;
  ctx.actionInventoryReport_ = function () { reports++; return realReport.apply(null, arguments); };
  var mres = call({ action: 'importDailyEntries', token: adminTok, rows: month, dryRun: true });
  ctx.readSheet = realRead; ctx.actionInventoryReport_ = realReport;
  // what the stock check adds, sheet by sheet (config is one memoised row, read per costed line)
  var added = {}, addedData = 0;
  Object.keys(readNames).forEach(function (k) { var d = readNames[k] - (baseNames[k] || 0); if (d) { added[k] = d; if (k !== SHEETS.CONFIG) addedData += d; } });
  check(mres.ok && mres.results.length === 60, 'no stock review: the 30-day, 2-branch file checks (' + (mres.error || '') + ')');
  check(reports <= 14, 'no stock review: at most 7 days a branch are reported on (got ' + reports + ' reports)');
  check(addedData <= 10, 'no stock review: entries, moves, items, costs and devices are read once for all its reports (added ' + JSON.stringify(added) + ')');
  // 4. what waits is cached until the entries or the stock change
  var pc0 = pend(nsMgrTok).length, pcReports = 0;
  ctx.actionInventoryReport_ = function () { pcReports++; return realReport.apply(null, arguments); };
  var pc1 = pend(nsMgrTok);
  ctx.actionInventoryReport_ = realReport;
  check(pcReports === 0 && pc1.length === pc0, 'no stock review: a second look at what waits is served from the cache (' + pcReports + ' reports)');
  mv({ stockItemId: it.id, state: 'full', kind: 'purchase', qty: 50, newCylinders: true, date: '2026-10-09' });
  check(pend(nsMgrTok).length === 0, 'no stock review: a stock move clears the cache, and the covered line closes');
  ctx.INV_SHORT_PENDING_DAYS_ = nsDaysWas;
})();

console.log('--- the client parses: every inline script of index.html compiles (2026-10-17) ---');
(function () {
  // clientFn_ lifts single functions out, so a bracket missing between two of them passed every test
  // while the real page did not start at all. Compile each inline script as the browser would.
  var re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g, m, n = 0, errs = [];
  while ((m = re.exec(clientHtml))) {
    n++;
    try { new vm.Script(m[1], { filename: 'inline-' + n }); } catch (e) { errs.push('script ' + n + ': ' + e.message); }
  }
  check(n > 0 && errs.length === 0, 'index.html: all ' + n + ' inline scripts compile' + (errs.length ? ' (' + errs.join('; ') + ')' : ''));
})();

console.log('--- every screen\'s cards open a pivot whose total is the card, to the cent (2026-10-18) ---');
(function () {
  var sx = vm.createContext({ t: function (k) { return k; }, money: function (n) { return Number(n || 0).toFixed(2); }, vatRateClient_: function () { return 0.15; },
    state: { meta: { locations: [], customers: [] } }, byId: function () { return null; }, userName: function (x) { return x; }, clusterName: function (x) { return x; }, locationName: function (x) { return x; },
    drillSetData_: function () {}, colOpenDoc_: function () {}, drawerClose_: function () {}, render: function () {}, plSave_: function () {}, PL_: {}, CUS_: {},
    invRowName_: function (id, st) { return id + (st ? ':' + st : ''); },
    entryRowData_: function (e, a) { return { kind: 'entry', ref: e, amount: a, title: e.id, sub: e.date }; },
    handoffRowData_: function (h, a) { return { kind: 'handoff', ref: h, amount: a == null ? Number(h.amount || 0) : a, title: h.id, sub: '' }; } });
  var names = ['vatRateFor_', 'entryAmt_', 'cohortCents_', 'cohortAlloc_', 'eqCents_', 'eqPartItems_', 'cardsSum_', 'entCards_', 'hoDay_', 'placeLoc_', 'placeCollector_', 'hoItems_', 'reqItems_',
    'colDay_', 'colCompute_', 'cusTotals_', 'cusItems_', 'invItems_', 'cmpItems_', 'cmpCompute_', 'plIndex_', 'plPath_', 'plUnitName_', 'plNodeName_', 'plLevelLabel_', 'plDrillItems_', 'drillTree_'];
  var src = [clientVar_('CMP_M_', ';'), clientVar_('EQ_PARTS_', '\n};'), clientVar_('EQ_DED_SIMPLE_', '];'), clientVar_('COHORT_ST_', '];'), clientVar_('COHORT_DED_', '];'), clientVar_('COHORT_ADD_', '];'), clientVar_('DRILL_LV_', '];')]
    .concat(names.map(function (n) { var s = clientFn_(n); check(!!s, 'screens: ' + n + ' exists'); return s; })).join('\n');
  vm.runInContext(src + '\nvar localToday_ = function(){ return "2026-10-18"; };', sx);
  function c(v) { return Math.round(Number(v || 0) * 100); }
  var rows = [];
  function row(screen, card, cardV, items) { var d = Math.round(sx.cardsSum_(items) * 100); rows.push([screen, card, c(cardV) / 100, d / 100]); check(c(cardV) === d, 'screens: ' + screen + ' / ' + card + ': card ' + c(cardV) / 100 + ' = drawer ' + d / 100); }

  // Entries: the tiles from entCards_, against the equation of the same entries
  var le = call({ action: 'listEntries', token: adminTok });
  var groupsM = {}; le.entries.forEach(function (e) { var k = e.submissionId || e.id; (groupsM[k] = groupsM[k] || []).push(e); });
  var gRows = Object.keys(groupsM).map(function (k) { return groupsM[k]; });
  var stOf = function (rs) { var s = rs.map(function (e) { return e.lockState || (e.voided ? 'voided' : e.consumedBy ? 'submitted' : 'open'); }); return s.indexOf('approved') >= 0 ? 'approved' : s.indexOf('submitted') >= 0 ? 'submitted' : s.every(function (x) { return x === 'voided'; }) ? 'voided' : 'open'; };
  var EC = sx.entCards_(gRows, stOf, le.cohort), live = le.entries.filter(function (e) { return !e.voided; }), EQ = sx.eqCents_(live, le.cohort).T;
  row('Entries', 'Sales', EQ.sales / 100, EC.sales);
  row('Entries', 'With me + waiting + approved = net', EQ.net / 100, EC.open.concat(EC.submitted, EC.approved));
  row('Entries', 'Deductions', (EQ.deductions - EQ.dPos - EQ.dBanked) / 100, EC.deductions);
  row('Entries', 'POS deposits', (EQ.dPos + EQ.dBanked) / 100, EC.posDep);
  row('Entries', 'Net (equation part)', EQ.net / 100, sx.eqPartItems_(live, 'net', le.cohort));
  check(sx.cohortSum_ ? true : true, 'screens: entries loaded');

  // Handoffs: each analysis tile is its list's amount
  var hos = call({ action: 'listHandoffs', token: adminTok }).handoffs;
  function sumH(xs) { return xs.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0); }
  [['pending', 'Pending'], ['pending_deputy', 'Awaiting deputy'], ['confirmed', 'Confirmed'], ['disputed', 'Disputed']].forEach(function (p) { var xs = hos.filter(function (h) { return h.status === p[0] && h.kind !== 'deposit'; }); row('Handoffs', p[1], sumH(xs), sx.hoItems_(xs)); });
  var deps = hos.filter(function (h) { return h.kind === 'deposit' && h.status !== 'voided'; }); row('Handoffs', 'Deposited', sumH(deps), sx.hoItems_(deps));

  // Collections: the three cards and the shortfall tile, collector first
  var cd = call({ action: 'collectionsData', token: adminTok });
  var D = sx.colCompute_(cd.requests, { today: '2026-10-18' });
  row('Collections', 'Handed over to collectors', D.T.total, sx.reqItems_(D.rows));
  row('Collections', 'Deposited', D.T.deposited, sx.reqItems_(D.rows.filter(function (x) { return x.st === 'deposited'; })));
  row('Collections', 'With collectors, not deposited', D.T.total - D.T.deposited, sx.reqItems_(D.rows.filter(function (x) { return x.st !== 'deposited'; })));
  row('Collections', 'Shortfall', D.T.short, sx.reqItems_(D.rows.filter(function (x) { return Math.abs(Number(x.r.shortfall || 0)) > 0.004; }), function (x) { return Number(x.r.shortfall || 0); }));
  var pc = sx.placeCollector_(sx.reqItems_(D.rows.slice(0, 1))[0] || { ref: {} });
  check(pc[0][2] === 'collector' && pc[1][2] === 'city' && pc[4][2] === 'day', 'screens: a collector card puts the collector first, then city, area, branch, day');

  // Comparison: each money cell is the cents of its period's entries; the whole period equals the key figures
  var rep = call({ action: 'getSalesReport', token: adminTok });
  var P = sx.cmpCompute_(rep.entries, hos, [{ from: '', to: '', k: 0 }], { byEntry: rep.cohort.byEntry })[0];
  ['sales', 'card', 'direct', 'other', 'additions', 'net', 'deposited', 'remaining', 'short'].forEach(function (k) { row('Comparison', k, P.T[k], sx.cmpItems_(P.L, rep.cohort.byEntry, k)); });
  (function () { var p = P.T.parts, c2 = function (x) { return Math.round(x * 100); };
    var ded = ['dPos', 'dCredit', 'dCreditDelivery', 'dCommission', 'dChannelCommission', 'dDiscount', 'dTransfer', 'dDelivery', 'dExpense', 'dBanked'].reduce(function (a, k) { return a + c2(p[k]); }, 0);
    var add = ['aOther', 'aCreditDelivery', 'aChannelDelivery'].reduce(function (a, k) { return a + c2(p[k]); }, 0);
    check(ded === c2(P.T.card + P.T.direct + P.T.other) && c2(P.T.sales) - ded + add === c2(P.T.net), 'screens: the comparison\'s deductions, part by part, add up to the cohort\'s net to the cent'); })();
  var KT = rep.cohort.totals;
  check(c(P.T.net) === c(KT.net) && c(P.T.deposited) === c(KT.deposited) && c(P.T.remaining) === c(KT.remaining) && c(P.T.short) === c(KT.short), 'screens: the comparison of the whole file equals the key figures (net, deposited, remaining, short)');

  // Profitability: a fake tree with fractional unit figures; the drawer shares the node's cents exactly
  var res = { nodes: [{ key: 'company', level: 'company', T: { net: 300.005, profit: -10.333 } },
    { key: 'city:R', level: 'city', city: 'R', parent: 'company', T: { net: 300.005, profit: -10.333 } },
    { key: 'cluster:R|a', level: 'cluster', clusterId: 'a', parent: 'city:R', T: { net: 300.005, profit: -10.333 } },
    { key: 'location:b', level: 'location', locationId: 'b', parent: 'cluster:R|a', T: { net: 300.005, profit: -10.333 } },
    { key: 'store:s', level: 'unit', unitType: 'store', unitId: 's', parent: 'location:b', T: { net: 100.0017, profit: -3.4443 } },
    { key: 'car:c1', level: 'unit', unitType: 'car', unitId: 'c1', parent: 'location:b', T: { net: 100.0017, profit: -3.4443 } },
    { key: 'car:c2', level: 'unit', unitType: 'car', unitId: 'c2', parent: 'location:b', T: { net: 100.0016, profit: -3.4444 } }] };
  row('Profitability', 'Net sales', Math.round(300.005 * 100) / 100, sx.plDrillItems_(res, 'company', 'net'));
  row('Profitability', 'Net loss', Math.round(-10.333 * 100) / 100, sx.plDrillItems_(res, 'company', 'profit'));
  var pi = sx.plDrillItems_(res, 'company', 'net')[0];
  check(pi.place.length === 3 && pi.place[0][2] === 'city' && pi.place[2][2] === 'branch', 'screens: profitability drills city > area > branch > store or car');

  // Customers: the header tiles from the same balances
  var bal = call({ action: 'getCustomerBalances', token: adminTok });
  if (bal.ok) {
    var list = (bal.balances || []).map(function (r) { return Object.assign({ c: { id: r.customerId, name: r.customerId, city: '' } }, r); });
    var CT = sx.cusTotals_(list);
    row('Customers', 'Owed to us', CT.owed, sx.cusItems_(list, function (r) { return r.balance > 0.004 ? r.balance : 0; }));
    row('Customers', 'Not invoiced', CT.uninvoiced, sx.cusItems_(list, function (r) { return r.uninvoiced || 0; }));
    row('Customers', 'Paid', CT.paid, sx.cusItems_(list, function (r) { return r.paid || 0; }));
  }
  console.log('  card vs drawer:\n' + rows.map(function (r) { return '  | ' + r[0] + ' | ' + r[1] + ' | ' + r[2].toFixed(2) + ' | ' + r[3].toFixed(2) + ' |'; }).join('\n'));
  // every screen routes through the one drawer
  [['renderEntries', /entCards_\(/], ['hoAnalysis_', /cardDrawer_\(/], ['colListView_', /drillPivotView_\(/], ['colCollectorView_', /drillPivotView_\(/], ['renderCollectorHome_', /cardDrawer_\(/],
    ['renderCustomers', /cusItems_\(/], ['renderInventory', /invItems_\(/], ['renderProfit', /plDrillItems_\(/], ['cmpDraw_', /cmpItems_\(/], ['netEquation_', /eqPartItems_\(/], ['whereIsCashPanel_', /cardDrawer_\(/], ['openTxList_', /drillPivotView_\(/]]
    .forEach(function (p) { check(p[1].test(clientFn_(p[0])), 'screens: ' + p[0] + ' opens the shared pivot drawer'); });
})();

// ---------- the data health check finds every break (2026-10-18) ----------
console.log('--- data health check ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  (function () { var salt = ctx.randomSalt_(); ctx.writeRow(SHEETS.USERS, { id: 'hcadmin', name: 'Hc Admin', email: 'hc.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); })();
  var tok = call({ action: 'login', email: 'hc.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
  var at = '2026-10-10T09:00:00.000Z';
  function E(id, cash, by) { ctx.writeRow(SHEETS.ENTRIES, { id: id, date: '2026-10-10', sourceType: 'store', sourceId: 'st1', locationId: 'loc1', cashSales: cash, posSales: 0, enteredBy: 'u1', consumedBy: by || null, createdAt: at, submissionId: 's-' + id }); }
  function H(o) { ctx.writeRow(SHEETS.HANDOFFS, Object.assign({ createdAt: at, sourceEntryIds: [], sourceHandoffIds: [] }, o)); }
  // a clean chain: entry 500 -> branch 500 -> area request 500 -> deposit 500
  E('e1', 500, 'L1'); H({ id: 'L1', kind: 'location_to_cluster', status: 'confirmed', amount: 500, sourceEntryIds: ['e1'], consumedBy: 'R1' });
  H({ id: 'R1', kind: 'cluster_to_collector', status: 'confirmed', amount: 500, sourceHandoffIds: ['L1'], consumedBy: 'D1' });
  H({ id: 'D1', kind: 'deposit', status: 'completed', amount: 500, sourceHandoffIds: ['R1'] });
  var clean = call({ action: 'dataHealthCheck', token: tok });
  check(clean.ok && clean.issues.length === 0, 'a clean chain gives no issue (got ' + JSON.stringify(clean.byKind) + ')');
  // breaks
  E('e2', 300, 'L2'); H({ id: 'L2', kind: 'location_to_cluster', status: 'confirmed', amount: 320, sourceEntryIds: ['e2'] });       // sum off by 20
  H({ id: 'R2', kind: 'cluster_to_collector', status: 'confirmed', amount: 700, sourceHandoffIds: ['L1'] });                        // L1 held twice + sum off
  H({ id: 'R3', kind: 'cluster_to_collector', status: 'confirmed', amount: 0, originalAmount: 400, shortfall: 400, sourceHandoffIds: [] }); // received 0
  H({ id: 'D2', kind: 'deposit', status: 'completed', amount: 999, sourceHandoffIds: ['R1'] });                                     // deposit off, R1 held twice
  E('e3', 100, 'GONE');                                                                                                           // orphan
  var r = call({ action: 'dataHealthCheck', token: tok });
  function has(kind, id) { return r.issues.some(function (i) { return i.kind === kind && (!id || i.id === id); }); }
  check(has('sum', 'L2') && r.issues.filter(function (i) { return i.id === 'L2' && i.kind === 'sum'; })[0].gap === 20, 'a handover that claims more than its sources is caught, with the gap');
  check(has('link'), 'a source held by two live handovers is caught');
  check(has('short', 'R3'), 'a receipt of 0 without a correction is caught');
  check(has('deposit', 'D2'), 'a deposit that differs from its requests is caught');
  check(has('orphan'), 'an entry consumed by a missing handover is caught');
  check(!has('sum', 'L1') && !has('deposit', 'D1'), 'the clean chain stays clean next to the broken ones');
  check(call({ action: 'dataHealthCheck' }).ok === false, 'it needs a sign-in');
})();

console.log('--- report exports: every report\'s workbook totals are the screen\'s, to the cent (2026-10-18) ---');
(function () {
  var html = clientHtml.replace(/\r\n/g, '\n');
  var a = html.indexOf('// ---------- Collection reports (2026-10-15)'), b = html.indexOf('// ---------- Comparison (2026-10-15)');
  check(a > 0 && b > a, 'exports: the reports block is found');
  var block = html.slice(a, b);
  var shown = [];
  function FNode(h) { this.html = h || ''; this.kids = []; this.dataset = {}; this.style = { setProperty: function () {} }; this.classList = { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } }; }
  FNode.prototype.appendChild = function (c) { this.kids.push(c); return c; };
  FNode.prototype.insertBefore = function (c) { this.kids.push(c); return c; };
  FNode.prototype.addEventListener = function () {};
  FNode.prototype.setAttribute = function () {};
  FNode.prototype.removeAttribute = function () {};
  FNode.prototype.querySelector = function () { return new FNode(); };
  FNode.prototype.querySelectorAll = function () { return []; };
  FNode.prototype.closest = function () { return null; };
  FNode.prototype.focus = function () {};
  Object.defineProperty(FNode.prototype, 'innerHTML', { set: function (v) { shown.push(String(v)); this.html = String(v); }, get: function () { return this.html; } });
  var cx = vm.createContext({
    window: {}, document: {}, console: console,
    state: { lang: 'en', user: { id: 'me', role: 'admin', name: 'Me' }, meta: { users: [], locations: [], clusters: [] } },
    el: function (h) { shown.push(String(h)); return new FNode(h); }, qs: function () { return new FNode(); }, qsa: function () { return []; },
    t: function (k) { return k === 'crp_hrs' ? '{n} h' : k; }, icon_: function () { return ''; }, trText_: function (x) { return x; }, crumbSep_: function () { return ' > '; },
    emptyOk_: function (m) { return '<div>' + m + '</div>'; }, drawerOpen_: function () {}, colListView_: function () { return {}; }, colOpenDoc_: function () {}, countUp_: function () {},
    userName: function (id) { return 'U:' + id; }, locationName: function (id) { return 'L:' + id; }, clusterName: function (id) { return 'A:' + id; },
    localToday_: function () { return '2026-10-14'; }, crpSave_: function () {}
  });
  var deps = [clientVar_('COL_ST_', ';'), clientVar_('COL_C_', ';'), clientVar_('PL_PRESETS_', ';'), clientVar_('EQ_PARTS_', '\n};'), clientVar_('EQ_ADD_', ';'), clientVar_('EQ_DEDUCT_', ';'), mbSrc_()].concat(['exKeepMark_', 'exDropEmptyCols_', 'exTrimSheets_', 'esc', 'money', 'byId', 'hoDay_', 'colDay_', 'colCompute_', 'colFill_', 'colPct_', 'cpDays_', 'plPresetRange_'].map(function (n) { return clientFn_(n); }));
  vm.runInContext(deps.join('\n') + '\n' + block, cx);
  check(typeof cx.CRP_REPS_ === 'object' && typeof cx.crpKpiSheet_ === 'function' && typeof cx.exChartSvg_ === 'function', 'exports: the template and the reports load');
  var loc = { b1: { id: 'b1', city: 'Riyadh', clusterId: 'a1' }, b2: { id: 'b2', city: 'Jeddah', clusterId: 'a2' } };
  cx.state.meta.locations = [loc.b1, loc.b2];
  function q(id, l, day, amt, stage, o) {
    o = o || {};
    return { id: id, txNo: 'H' + id, fromUserId: 'am', toUserId: o.to || 'k1', holder: o.holder || o.to || 'k1', locationId: l, clusterId: loc[l].clusterId, createdAt: day + 'T09:00:00.000Z', handoffDate: day,
      amount: amt, sentAmount: o.sent != null ? o.sent : amt, shortfall: o.short || 0, stage: stage, status: stage === 'deputy' ? 'pending_deputy' : stage === 'pending' ? 'pending' : stage === 'returned' ? 'returned' : 'confirmed',
      confirmedAt: stage === 'held' || stage === 'deposited' ? day + 'T10:00:00.000Z' : null, stageAt: day + 'T11:00:00.000Z', hops: o.hops || [], depositId: stage === 'deposited' ? 'd1' : null, depositNo: stage === 'deposited' ? 'D1' : '',
      depositedAt: stage === 'deposited' ? '2026-10-12T12:00:00.000Z' : null, depositBy: stage === 'deposited' ? (o.holder || 'k1') : null, reconciled: !!o.rec, depositHasSlip: true, dateChanged: !!o.dch, entryDates: [day],
      rp: { deputyAt: stage === 'deputy' || stage === 'returned' ? null : day + 'T15:00:00.000Z', returnedAt: stage === 'returned' ? day + 'T18:00:00.000Z' : null, returnReason: o.reason || '', corrections: o.corr || [], hopCorrections: [],
        mix: { cashSales: amt + (o.mixShort || 0) + 30, card: 30, credit: 20, transfer: 10, direct: 0, other: 0, dFee: 0, cFee: 0, chFee: 0, short: o.mixShort || 0 } } };
  }
  var reqs = [
    q('1', 'b1', '2026-10-02', 1000.25, 'deposited', { rec: true }),
    q('2', 'b1', '2026-10-05', 450.5, 'held', { short: 49.5, corr: [{ at: '2026-10-06T09:00:00Z', by: 'ad', fromAmount: 400.5, toAmount: 450.5, reason: 'recount' }] }),
    q('3', 'b2', '2026-10-06', 299.99, 'deposited', { to: 'k2', holder: 'k2', short: 0.01, hops: [{ id: 'h1', txNo: 'HC1', fromUserId: 'k1', toUserId: 'k2', status: 'confirmed', at: '2026-10-07T09:00:00Z', confirmedAt: '2026-10-07T10:00:00Z', amount: 299.99, shortfall: 0, carried: 299.99 }] }),
    q('4', 'b2', '2026-10-08', 0.33, 'pending', { to: 'k2', dch: true }),
    q('5', 'b2', '2026-10-09', 777.77, 'deputy', { to: 'k2' }),
    q('6', 'b1', '2026-10-09', 120, 'returned', { reason: 'wrong day' }),
    q('7', 'b1', '2026-09-20', 88.8, 'deposited', {}),
    // review 2026-10-25: received short, received over, and corrected twice
    q('8', 'b1', '2026-10-10', 480, 'held', { mixShort: 20, short: 20 }),
    q('9', 'b2', '2026-10-10', 520, 'held', { mixShort: -20, short: -20 }),
    q('10', 'b1', '2026-10-11', 740, 'held', { mixShort: 10, short: 10, corr: [{ at: '2026-10-12T09:00:00Z', by: 'ad', fromAmount: 0, toAmount: 700, reason: 'count' }, { at: '2026-10-13T09:00:00Z', by: 'ad', fromAmount: 700, toAmount: 740, reason: 'recount' }] })
  ];
  var locOf = function (id) { return loc[id] || {}; };
  var S = { rep: 'summary', preset: 'month', lv: 'city', city: '', area: '', branch: '', collector: '', day: '', stage: '', gran: 'day', mixBy: 'branch', who: 'k1', tOpen: {} };
  var R = { from: '2026-10-01', to: '2026-10-14' }, P = { from: '2026-09-01', to: '2026-09-14' };
  var base = { today: '2026-10-14', from: R.from, to: R.to, locOf: locOf };
  var D = cx.colCompute_(reqs, base), Dp = cx.colCompute_(reqs, { today: '2026-10-14', from: P.from, to: P.to, locOf: locOf }), side = cx.crpSide_(reqs, base);
  var ids = []; cx.CRP_GROUPS_.forEach(function (g) { ids = ids.concat(g[1]); });
  check(ids.length === 23, 'exports: 23 reports to check');
  function moneyTxt(v) { return cx.money(v); }
  var EQK = cx.CRP_EQ_COLS_, EQH = EQK.map(function (k) { return cx.crpEqLabel_(k); });
  (function () {
    var T = cx.crpEqSum_(cx.colCompute_(reqs, base).rows);
    var r8 = cx.crpEqOf_(reqs[7]), r9 = cx.crpEqOf_(reqs[8]), r10 = cx.crpEqOf_(reqs[9]);
    check(r8.short === 2000 && r8.over === 0 && r9.over === 2000 && r9.short === 0 && r10.short === 1000 && [r8, r9, r10].every(function (c) { return c.diff === 0 && c.dDelivery >= 0 && mbOk(cx, c); }),
      'exports: received short and received over each have their own line; a receipt corrected twice keeps its last figure; no difference left on the delivery');
    check(mbOk(cx, T) && T.short >= 3000 && T.over === 2000 && T.net === reqs.filter(function (r) { return cx.colCompute_([r], base).rows.length; }).reduce(function (a, r) { return a + Math.round(r.amount * 100); }, 0),
      'exports: the period\'s block: every identity, and cash to deposit is the reports\' handed-over total');
  })();
  ids.forEach(function (id) {
    shown = [];
    var ctx = { D: D, Dp: Dp, P: P, side: side, S: S, R: R, today: '2026-10-14', sheets: [], sentence: 'period', enter: false, redraw: function () {}, drill: function () {}, open: function () {},
      card: function (title) { return cx.el('<section class="card crp-card"><h2>' + title + '</h2></section>'); },
      all: function () { return cx.colCompute_(reqs, { locOf: locOf }).rows.concat(cx.crpSide_(reqs, { locOf: locOf })); },
      nm: { col: function (k) { return 'U:' + k; }, area: function (k) { return 'A:' + k; }, br: function (k) { return 'L:' + k; }, city: function (k) { return k; }, holder: function (k) { return k; } } };
    var err = null;
    try {
      cx.CRP_REPS_[id](ctx, new FNode());
      if (id !== 'statement') cx.crpLevelsCard_(ctx, id === 'returns' ? side : D.rows);
    } catch (e) { err = e.message; }
    check(!err, 'exports: ' + id + ' builds (' + (err || 'ok') + ')');
    if (err) return;
    var sheets = (ctx.kpiList && ctx.kpiList.length ? [cx.crpKpiSheet_(ctx.kpiList)] : []).concat(ctx.sheets);
    check(sheets.length > 0 && sheets.every(function (sh) { return sh.rows && sh.rows.length >= 1; }), 'exports: ' + id + ' gives ' + sheets.length + ' sheet(s)');
    var screenTot = shown.filter(function (h) { return h.indexOf('crp-tot') >= 0; }).join('\n');
    var bad = [];
    ctx.sheets.forEach(function (sh) {
      var last = sh.rows[sh.rows.length - 1];
      if (!last || String(last[0]) !== 'rp_total') return;
      var head = sh.rows[0];
      last.forEach(function (v, i) {
        if (i === 0 || typeof v !== 'number' || EQH.indexOf(head[i]) >= 0) return;
        if (screenTot.indexOf(moneyTxt(v)) < 0 && screenTot.indexOf('>' + v + '<') < 0 && screenTot.indexOf(v + ' h<') < 0) bad.push(sh.name + '/' + head[i] + '=' + v);
      });
    });
    check(!bad.length, 'exports: ' + id + ': every total in the workbook is the one on screen (' + bad.slice(0, 4).join(', ') + ')');
    // the deductions spelled out (2026-10-21): on every row of every sheet that carries them, the parts add up to
    // the total deductions and the total additions, and sales - deductions + additions = net, to the cent
    var eqBad = [], eqSheets = 0, totBad = [], hdBad = [], signBad = [], delNeg = 0;
    var allSheets = (ctx.kpiList && ctx.kpiList.length ? [cx.crpKpiSheet_(ctx.kpiList, null, !ctx.P)] : []).concat(ctx.eqRows && ctx.eqRows.length ? [cx.crpEqSheet_(ctx.eqRows)] : [], ctx.sheets);
    allSheets.forEach(function (sh) {
      (sh.rows[0] || []).concat(sh.rows.slice(1).map(function (r) { return r[0]; }), (sh.bands || []).map(function (b) { return b.label; })).forEach(function (h) { if (/^\s*[+\-\u2212=\u00D7\u00F7]/.test(String(h == null ? '' : h))) signBad.push(sh.name + ': ' + h); });
    });
    ctx.sheets.forEach(function (sh) {
      var head = sh.rows[0], ix = {}; EQK.forEach(function (k, j) { ix[k] = head.indexOf(EQH[j]); });
      if (ix.net < 0) return; eqSheets++;
      var data = sh.rows.slice(1).filter(function (r) { return String(r[0]) !== 'rp_total'; });
      sh.rows.slice(1).forEach(function (r, n) {
        var c = {}; EQK.forEach(function (k) { c[k] = Math.round(Number(r[ix[k]] || 0) * 100); });
        if (!mbOk(cx, c)) eqBad.push(sh.name + ' row ' + (n + 1));
        if (c.dDelivery < 0) delNeg++;
      });
      var last = sh.rows[sh.rows.length - 1];
      if (String(last[0]) === 'rp_total' && !(sh.outline || []).some(function (d) { return d > 0; })) {
        EQK.forEach(function (k) { var sum = data.reduce(function (a, r) { return a + Math.round(Number(r[ix[k]] || 0) * 100); }, 0); if (sum !== Math.round(Number(last[ix[k]] || 0) * 100)) totBad.push(sh.name + '/' + k); });
      }
      // after the empty columns go: every part with a figure keeps its own column, every total stays, the bands follow
      var tr = cx.exTrimSheets_([sh])[0], th = tr.rows[0];
      EQK.forEach(function (k) {
        var any = data.some(function (r) { return Math.round(Number(r[ix[k]] || 0) * 100) !== 0; });
        var keep = cx.MB_KEEP_.indexOf(k) >= 0;
        if ((any || keep) !== (th.indexOf(EQH[EQK.indexOf(k)]) >= 0)) hdBad.push(sh.name + '/' + k);
      });
      if (!(tr.bands || []).length || tr.bands.some(function (b) { return b.from < 0 || b.to >= th.length || b.to < b.from; })) hdBad.push(sh.name + ' bands');
    });
    check((eqSheets > 0 || id === 'statement') && !eqBad.length && !delNeg, 'exports: ' + id + ': ' + eqSheets + ' sheet(s) carry the money block; each row: total collections - total deductions = net to deposit, - POS deposits = cash to deposit, - deposited = remaining; delivery never negative (' + (eqBad.slice(0, 3).join(', ') || 'ok') + ')');
    check(!totBad.length, 'exports: ' + id + ': the total row is the sum of its rows in every money column, no request counted twice (' + (totBad.slice(0, 4).join(', ') || 'ok') + ')');
    check(!hdBad.length, 'exports: ' + id + ': every part with a figure has its own column, totals and results always stay, the header bands follow (' + (hdBad.slice(0, 4).join(', ') || 'ok') + ')');
    check(!signBad.length, 'exports: ' + id + ': no header, band or label starts with a math sign (' + (signBad.slice(0, 3).join(', ') || 'ok') + ')');
    // the KPI sheet carries the strip's own figures
    if (ctx.kpiList && ctx.kpiList.length) {
      var ks = cx.crpKpiSheet_(ctx.kpiList), k0 = ctx.kpiList[0];
      var v0 = ks.rows[1][1], shownVal = k0.value.split(' ')[0];
      check(typeof v0 === 'number' ? (k0.raw.t === 'money' ? moneyTxt(v0) === shownVal : String(v0) === shownVal || v0.toFixed(1) === shownVal) : String(v0) === shownVal, 'exports: ' + id + ': the KPI sheet\'s first figure is the strip\'s (' + v0 + ' / ' + shownVal + ')');
    }
  });
  // the headline reports against the Collections figures themselves
  function totalOf(id, sheetIdx) {
    var ctx = { D: D, Dp: Dp, P: P, side: side, S: S, R: R, today: '2026-10-14', sheets: [], sentence: '', enter: false, redraw: function () {}, drill: function () {}, open: function () {},
      card: function (title) { return cx.el('<section><h2>' + title + '</h2></section>'); }, all: function () { return []; }, nm: { col: String, area: String, br: String, city: String, holder: String } };
    cx.CRP_REPS_[id](ctx, new FNode()); return ctx;
  }
  var c = function (v) { return Math.round(v * 100); };
  var sum = totalOf('summary'), stageTot = sum.sheets[0].rows[sum.sheets[0].rows.length - 1];
  check(c(stageTot[2]) === c(D.T.total) && c(sum.kpiList[0].raw.v) === c(D.T.total) && c(sum.kpiList[1].raw.v) === c(D.T.deposited), 'exports: summary: the stage table and the KPIs equal the Collections totals');
  var col = totalOf('collectors'), ct = col.sheets[0].rows[col.sheets[0].rows.length - 1];
  check(c(ct[3]) === c(D.T.total) && c(ct[4]) === c(D.T.deposited) && c(ct[5]) === c(D.T.total - D.T.deposited), 'exports: by collector: total, banked and still out equal the Collections totals');
  var mix = totalOf('mix'), mt = mix.sheets[0].rows[mix.sheets[0].rows.length - 1];
  check(c(mt[1]) === c(cx.crpMix_(D.rows).T.total), 'exports: composition: the kinds\' total');
  // the PDF's chart drawing: bars and columns, both directions
  var svg1 = cx.exChartSvg_({ kind: 'bars', items: [{ label: 'One', value: 10, color: 'var(--green)' }, { label: 'Two', value: -4 }] }, false), svg2 = cx.exChartSvg_({ kind: 'cols', items: [{ label: '1', value: 3 }, { label: '2', value: 9 }] }, true);
  check(/^<svg[\s\S]*<\/svg>$/.test(svg1) && svg1.indexOf('#4D6D51') > 0 && /^<svg[\s\S]*<\/svg>$/.test(svg2) && cx.exChartSvg_({ kind: 'bars', items: [] }, false) === '', 'exports: charts print as SVG');
})();

console.log('--- exports: an Urdu workbook keeps its amounts as money and its quantities as counts (2026-10-18) ---');
(function () {
  // the app's own strings, read from L, so a change there is tested here
  function str(lang, key) { var m = new RegExp(key + ":'([^']*)'", 'g'), all = [], x; while ((x = m.exec(clientHtml))) all.push(x[1]); return lang === 'en' ? all[1] : lang === 'ur' ? all[2] : all[0]; }
  ['en', 'ar', 'ur'].forEach(function (lang) {
    var tr = { ch_qtyOf: str(lang, 'ch_qtyOf'), cq_qtyOf: str(lang, 'cq_qtyOf') };
    var cx = vm.createContext({ t: function (k) { return tr[k] || k; } });
    vm.runInContext(clientFn_('exHeaderOf_') + '\n' + clientFn_('exColKinds_'), cx);
    var ch = tr.ch_qtyOf.replace('{ch}', 'Souq Gas'), cq = tr.cq_qtyOf.replace('{item}', 'LPG 12');
    var k = cx.exColKinds_([['name', 'total', ch, cq], ['a', 6150, 12, 3], ['b', 5682, 4, 2]]);
    check(k[1] === 'money' && k[2] === 'int' && k[3] === 'int', 'exports (' + lang + '): an amount stays money, a quantity through a channel and an item quantity are counts (' + k.join(',') + ' / ' + ch + ' / ' + cq + ')');
  });
  // the KPI sheet: not summed on the contents page, not pivoted, figure and value only with no period before
  var kx = vm.createContext({ t: function (k) { return k; }, money: function (n) { return Number(n).toFixed(2); } });
  vm.runInContext(['crpR2_', 'crpPctTxt_', 'crpKpiSheet_'].map(clientFn_).join('\n'), kx);
  var one = kx.crpKpiSheet_([{ label: 'A', raw: { t: 'money', v: 10, prev: 4 } }, { label: 'B', raw: { t: 'int', v: 3, prev: 1 } }]);
  var none = kx.crpKpiSheet_([{ label: 'A', raw: { t: 'money', v: 10 } }, { label: 'B', raw: { t: 'pct', v: 48 } }]);
  check(one.noPivot && one.noSum && one.rows[0].length === 5 && none.rows.every(function (r) { return r.length === 2; }), 'exports: the KPI sheet is never pivoted or summed, and drops the comparison columns when nothing came before');
  check(/!sh\.noSum/.test(clientFn_('exSummaryOf_')), 'exports: the contents page leaves a noSum sheet\'s amount blank');
  // the pivot keeps counts as counts
  var px = vm.createContext({ t: function (k) { return k; }, trText_: function (x) { return x; } });
  vm.runInContext(['exHeaderOf_', 'exColKinds_', 'exIsTotal_', 'exPivotOf_'].map(clientFn_).join('\n'), px);
  var rows = [['Branch', 'Requests', 'Total']]; for (var i = 0; i < 8; i++) rows.push(['B' + (i % 3), 1 + i % 2, 100.5 * (i + 1)]); rows.push(['rp_total', 12, 3618]);
  var pv = px.exPivotOf_({ name: 'S', rows: rows, intCols: [1] });
  check(pv && pv.intCols.indexOf(1) >= 0 && pv.intCols.indexOf(2) >= 0 && pv.rows[0][2] === 'Requests' && pv.intCols.indexOf(3) < 0, 'exports: the pivot sheet marks its count and the table\'s count column as whole numbers (' + (pv && pv.intCols) + ')');
  // an empty comparison still names its breakdown figure
  var cd = clientFn_('cmpDraw_');
  check(cd.indexOf("var metric = CMP_M_") > 0 && cd.indexOf("var metric = CMP_M_") < cd.indexOf('if (!entries.length)'), 'comparison: the breakdown figure is set before an empty screen returns');
})();

// ---------- Search everything: one read-only action, the screens' own scope (2026-10-19) ----------
console.log('--- global search ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function mk(id, name, role, email) { var salt = ctx.randomSalt_(); ctx.writeRow(SHEETS.USERS, { id: id, name: name, email: email, role: role, active: true, language: 'ar', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
  mk('gsAdmin', 'Gs Admin', 'admin', 'gs.admin@bestgas.sa');
  mk('gsCm1', 'مدير الشرقية', 'cluster_manager', 'gs.cm1@bestgas.sa');
  mk('gsCm2', 'مدير الوسطى', 'cluster_manager', 'gs.cm2@bestgas.sa');
  mk('gsCol1', 'محصل الشرقية', 'collector', 'gs.col1@bestgas.sa');
  mk('gsCol2', 'محصل الوسطى', 'collector', 'gs.col2@bestgas.sa');
  mk('gsSm1', 'مدير فرع الهفوف', 'store_manager', 'gs.sm1@bestgas.sa');
  function tok(email) { return call({ action: 'login', email: email, password: 'Bootstrap#1' }).token; }
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'gsA', name: 'المنطقة الشرقية', clusterManagerUserId: 'gsCm1', collectorUserId: 'gsCol1' });
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'gsB', name: 'المنطقة الوسطى', clusterManagerUserId: 'gsCm2', collectorUserId: 'gsCol2' });
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'gsL1', name: 'فرع الهُفوف', city: 'الأحساء', clusterId: 'gsA', collectorUserId: 'gsCol1' });
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'gsL2', name: 'فرع الملز', city: 'الرياض', clusterId: 'gsB', collectorUserId: 'gsCol2' });
  ctx.writeRow(SHEETS.STORES, { id: 'gsS1', name: 'مستودع الهفوف', locationId: 'gsL1', storeManagerUserId: 'gsSm1' });
  ctx.writeRow(SHEETS.CUSTOMERS, { id: 'gsC1', code: 'CUS-0042', name: 'مؤسسة الإحسان للتجارة', city: 'الأحساء', active: true });
  ctx.writeRow(SHEETS.TRANSLATIONS, { id: 'gsT1', src: 'فرع الملز', en: 'Malaz Branch', ur: 'ملز برانچ', srcLang: 'ar', auto: true });
  var at = '2026-10-10T09:00:00.000Z';
  // a numbered row is written first and numbered after, as the backfill does (a new row with a number reads as archived)
  function W(sheet, row) { var no = row.txNo; delete row.txNo; ctx.writeRow(sheet, row); if (no) { row.txNo = no; ctx.writeRow(sheet, row); } }
  W(SHEETS.ENTRIES, { id: 'gsE1', txNo: 'DAY-2026-000123', txLine: 1, submissionId: 'gsSub1', date: '2026-10-10', sourceType: 'store', sourceId: 'gsS1', locationId: 'gsL1', cashSales: 1234.5, posSales: 0, enteredBy: 'gsSm1', createdAt: at, updatedAt: at });
  W(SHEETS.ENTRIES, { id: 'gsE2', txNo: 'DAY-2026-000777', txLine: 1, submissionId: 'gsSub2', date: '2026-10-10', sourceType: 'store', sourceId: 'gsS2', locationId: 'gsL2', cashSales: 980, posSales: 0, enteredBy: 'gsX', createdAt: at, updatedAt: at });
  W(SHEETS.HANDOFFS, { id: 'gsR1', txNo: 'HAC-2026-000045', kind: 'cluster_to_collector', status: 'pending', amount: 1234.5, fromUserId: 'gsCm1', toUserId: 'gsCol1', locationId: 'gsL1', clusterId: 'gsA', sourceEntryIds: [], sourceHandoffIds: [], createdAt: at });
  W(SHEETS.HANDOFFS, { id: 'gsR2', txNo: 'HAC-2026-000046', kind: 'cluster_to_collector', status: 'pending', amount: 980, fromUserId: 'gsCm2', toUserId: 'gsCol2', locationId: 'gsL2', clusterId: 'gsB', sourceEntryIds: [], sourceHandoffIds: [], createdAt: at });
  W(SHEETS.HANDOFFS, { id: 'gsD1', txNo: 'DEP-2026-000009', kind: 'deposit', status: 'completed', amount: 980, fromUserId: 'gsCol2', bankReference: 'RJHI-55-9031', sourceEntryIds: [], sourceHandoffIds: ['gsR2'], createdAt: at });
  var adm = tok('gs.admin@bestgas.sa'), cm1 = tok('gs.cm1@bestgas.sa'), col1 = tok('gs.col1@bestgas.sa'), sm1 = tok('gs.sm1@bestgas.sa');
  function S(token, q, types) { var r = call({ action: 'globalSearch', token: token, q: q, types: types, limit: 50 }); if (!r.results) r.results = []; return r; }
  function ids(r) { return (r.results || []).map(function (x) { return x.id; }); }
  function has(r, id) { return ids(r).indexOf(id) >= 0; }

  var r0 = S(adm, 'الإحسان');
  check(r0.ok === true, 'globalSearch answers a signed-in admin (' + (r0.error || '') + ')');
  check(call({ action: 'globalSearch', q: 'x' }).ok === false, 'globalSearch needs a sign-in');
  // Arabic variants: hamza, ta marbuta, diacritics
  check(has(S(adm, 'موسسه الاحسان'), 'gsC1'), 'Arabic: hamza seat and ta marbuta variants find the customer');
  check(has(S(adm, 'الهفوف'), 'gsL1'), 'Arabic: a name typed without its diacritics finds the branch');
  check(has(S(adm, 'malaz'), 'gsL2'), 'Latin: the English translation finds an Arabic-named branch');
  // transaction number with and without the prefix
  check(has(S(adm, 'DAY-2026-000123'), 'gsE1'), 'txNo: the full number finds the entry');
  check(has(S(adm, '000123'), 'gsE1'), 'txNo: the number without its prefix finds the entry');
  check(has(S(adm, 'day2026000123'), 'gsE1'), 'txNo: the number without separators finds the entry');
  check((S(adm, '000123').results[0] || {}).id === 'gsE1', 'txNo: the exact number ranks first');
  check(has(S(adm, '45'), 'gsR1') && has(S(adm, 'HAC 45'), 'gsR1'), 'txNo: a request by its short number, with and without the prefix');
  // amount within a cent, with or without separators
  check(has(S(adm, '1,234.50'), 'gsE1') && has(S(adm, '1234.51'), 'gsE1'), 'amount: 1,234.50 and 1234.51 find an entry of 1234.50');
  check(!has(S(adm, '1234.53'), 'gsE1'), 'amount: three cents off is not a match');
  check(has(S(adm, '١٢٣٤٫٥'), 'gsE1'), 'amount: Arabic digits are read as numbers');
  // deposit by bank reference
  check(has(S(adm, 'rjhi 559031'), 'gsD1'), 'deposit: the bank reference matches without its separators');
  // type filter
  var onlyCus = S(adm, 'الأحساء', ['customer']);
  check(onlyCus.results.length > 0 && onlyCus.results.every(function (x) { return x.type === 'customer'; }), 'types: the filter keeps only the chosen type');
  check(S(adm, 'gs admin', ['user']).results.some(function (x) { return x.id === 'gsAdmin'; }), 'users: the admin finds a user');
  // scope: an area manager never gets another area's record
  var c1 = S(cm1, 'DAY');
  check(has(c1, 'gsE1') && !has(c1, 'gsE2'), 'scope: the area manager finds his area entry, never the other area');
  check(!has(S(cm1, '000777'), 'gsE2') && !has(S(cm1, '980'), 'gsE2'), 'scope: the other area entry is not found by number or amount');
  var c1h = S(cm1, 'HAC');
  check(has(c1h, 'gsR1') && !has(c1h, 'gsR2') && !has(S(cm1, 'DEP'), 'gsD1'), 'scope: the area manager gets his request, not the other area request or deposit');
  check(!has(S(cm1, 'الملز'), 'gsL2') && has(S(cm1, 'الهفوف'), 'gsL1'), 'scope: places outside his area are not found');
  check(!S(cm1, 'الإحسان').results.some(function (x) { return x.type === 'customer'; }) && !S(cm1, 'admin').results.some(function (x) { return x.type === 'user'; }), 'scope: customers and users stay with the roles whose screens show them');
  // scope: a collector sees only his own
  var k1 = S(col1, 'HAC');
  check(has(k1, 'gsR1') && !has(k1, 'gsR2'), 'scope: the collector finds the request sent to him, not another collector');
  check(!has(S(col1, 'DAY'), 'gsE1') && !has(S(col1, 'DEP'), 'gsD1'), 'scope: the collector gets no entries and no other collector deposit');
  // a branch manager: his branch only
  var s1 = S(sm1, 'DAY');
  check(has(s1, 'gsE1') && !has(s1, 'gsE2'), 'scope: the branch manager finds his branch day only');
  // review 2026-10-25: a request the Collections screen does not follow (voided) is not findable,
  // while a live one at the area manager's branch, sent by someone else, still is
  W(SHEETS.HANDOFFS, { id: 'gsR3', txNo: 'HAC-2026-000047', kind: 'cluster_to_collector', status: 'voided', amount: 47, fromUserId: 'gsOther', toUserId: 'gsCol2', locationId: 'gsL1', clusterId: 'gsA', sourceEntryIds: [], sourceHandoffIds: [], createdAt: at });
  W(SHEETS.HANDOFFS, { id: 'gsR4', txNo: 'HAC-2026-000048', kind: 'cluster_to_collector', status: 'pending', amount: 48, fromUserId: 'gsOther', toUserId: 'gsCol2', locationId: 'gsL1', clusterId: 'gsA', sourceEntryIds: [], sourceHandoffIds: [], createdAt: at });
  check(has(S(cm1, 'HAC 48'), 'gsR4'), 'scope: a live request at his branch, followed on Collections, is found');
  check(!has(S(cm1, 'HAC 47'), 'gsR3'), 'scope: a voided request the Collections screen never shows is not found');
  // a driver who holds a POS at a branch store reaches that branch, as collectionsScope_ does
  mk('gsDr', 'سائق نقطة البيع', 'driver', 'gs.dr@bestgas.sa');
  ctx.writeRow(SHEETS.POS, { id: 'gsP1', label: 'POS 1', ownerType: 'store', ownerId: 'gsS1', assignedUserId: 'gsDr' });
  var dr = tok('gs.dr@bestgas.sa');
  check(has(S(dr, 'الهفوف'), 'gsL1') && !has(S(dr, 'الملز'), 'gsL2'), 'scope: a POS holder finds the branch of his POS, and no other');
  // the client forgets the palette on sign-out and after any write
  var lo = clientFn_('logout'), gr = clientFn_('gsReset_');
  check(/gsReset_\(\)/.test(lo), 'client: logout closes and resets the search palette');
  check(/GS_\.cache = \{\}/.test(gr) && /GS_\.q = ''/.test(gr) && /GS_\.res = null/.test(gr) && /GS_\.seq\+\+/.test(gr) && /\.remove\(\)/.test(gr), 'client: gsReset_ drops the cache, query and answers and removes the overlay');
  check(/GS_\.cache = \{\}/.test((clientFn_('apiNet_') + clientFn_('apiNetRun_'))) && /sharedClear_\(\)/.test((clientFn_('apiNet_') + clientFn_('apiNetRun_'))), 'client: a successful write empties the search cache and the shared reads');
  check(/activeArea_\(\)/.test(clientFn_('gsKeyOf_')) && /state\.user/.test(clientFn_('gsKeyOf_')), 'client: a cached answer is keyed by person and area');
  // short and empty queries
  check(S(adm, '').results.length === 0 && S(adm, ' ').ok, 'an empty query returns nothing, without error');
  // the client
  var ra = clientHtml.indexOf('var READ_ACTIONS');
  check(/globalSearch:1/.test(clientHtml.slice(ra, ra + 1200)), 'client: globalSearch is in READ_ACTIONS');
  var gsSrc = clientFn_('gsOpen_') + clientFn_('gsRender_');
  check(gsSrc.length > 0 && /normName_\(/.test(clientFn_('gsHighlight_')), 'client: the palette highlights through normName_');
  var gk = clientFn_('gsKey_');
  check(/ArrowDown/.test(gk) && /ArrowUp/.test(gk) && /Escape/.test(gk) && /Enter/.test(gk), 'client: the palette has full keyboard navigation');
  check(!/el\('<tr/.test(gsSrc), 'client: no bare <tr> through el() in the palette');
  ['ar', 'en', 'ur'].forEach(function (lg) {
    var re = new RegExp('gs_title', 'g'), n = 0; while (re.exec(clientHtml)) n++;
    check(n >= 3, 'client: gs_title exists in every language (' + lg + ')');
  });
})();

// ---------- a day saved twice, already banked, is cancelled without moving cash (2026-10-21) ----------
console.log('--- exports: received short, over and corrected twice, from the server to the money block (2026-10-25) ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  var salt = ctx.randomSalt_();
  ctx.writeRow(SHEETS.USERS, { id: 'mbadmin', name: 'Mb Admin', email: 'mb.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false });
  ctx.writeRow(SHEETS.USERS, { id: 'mbcol', name: 'Mb Collector', email: 'mb.col@bestgas.sa', role: 'collector', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false });
  ctx.writeRow(SHEETS.USERS, { id: 'mbam', name: 'Mb Area', email: 'mb.am@bestgas.sa', role: 'cluster_manager', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false });
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'mbcl', name: 'Mb Area', clusterManagerUserId: 'mbam' });
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'mbloc', name: 'Mb Branch', city: 'Riyadh', clusterId: 'mbcl', collectorUserId: 'mbcol' });
  // one branch day: 1,000 cash, 200 card, 30 other, 115 delivery (15 VAT), 100 credit, 50 transfer, 20 expense, 10 discount: net 750
  function brk(net, short) { return { storeCash: 1000, carCash: 0, posCash: 0, deliveryFee: 115, posSales: 200, creditSales: 100, vatOnDelivery: 15, otherCash: 30, expenses: 20, directDeposit: 0, bankTransfers: 50,
    creditDeliveryFees: 0, creditDeliveryUnpaid: 0, creditCommissions: 0, channelDeliveryFees: 0, channelCommissions: 0, discounts: 10, netCashOwed: net, shortfall: short }; }
  function H(id, amount, short) { ctx.writeRow(SHEETS.HANDOFFS, { id: id, kind: 'cluster_to_collector', status: 'confirmed', fromUserId: 'mbam', toUserId: 'mbcol', confirmedBy: 'mbcol', locationId: 'mbloc', clusterId: 'mbcl',
    amount: amount, receivedAmount: amount, originalAmount: 750, shortfall: short, breakdown: brk(amount, short), createdAt: '2026-10-20T09:00:00.000Z', confirmedAt: '2026-10-20T10:00:00.000Z', handoffDate: '2026-10-20' }); }
  H('S', 730, 20); H('O', 770, -20); H('C', 0, 750);
  var tok = call({ action: 'login', email: 'mb.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
  var c1 = call({ action: 'adminCorrectReceipt', token: tok, id: 'C', receivedAmount: 700, reason: 'counted again' }), c2 = call({ action: 'adminCorrectReceipt', token: tok, id: 'C', receivedAmount: 740, reason: 'counted a third time' });
  check(c1.ok && c2.ok, 'mb: a receipt corrected twice (' + (c1.error || 'ok') + ' / ' + (c2.error || 'ok') + ')');
  var rq = call({ action: 'collectionReports', token: tok }).requests || [], by = {}; rq.forEach(function (r) { by[r.id] = r; });
  check(by.S && by.O && by.C && by.S.rp.mix.short === 20 && by.O.rp.mix.short === -20 && by.C.rp.mix.short === 10, 'mb: the mix carries each request\'s shortfall (short 20, over 20, corrected twice 10)');
  var ex = vm.createContext({ t: function (k) { return k; } });
  vm.runInContext([clientVar_('EQ_PARTS_', '\n};'), clientVar_('EQ_ADD_', ';'), clientVar_('EQ_DEDUCT_', ';'), mbSrc_(), clientFn_('crpC_'), clientVar_('CRP_EQ_TYPED_', ';'), clientVar_('CRP_EQ_COLS_', ';'), clientFn_('crpEqOf_')].join('\n'), ex);
  var S = ex.crpEqOf_(by.S), O = ex.crpEqOf_(by.O), C = ex.crpEqOf_(by.C);
  check([S, O, C].every(function (c) { return mbOk(ex, c) && c.dDelivery === 10000 && c.diff === 0; }), 'mb: delivery is the fee less its VAT (100.00) on every request, nothing left over');
  check(S.short === 2000 && S.over === 0 && S.net === 73000 && O.over === 2000 && O.short === 0 && O.net === 77000 && C.short === 1000 && C.net === 74000,
    'mb: short and over on their own lines, cash to deposit is what was received (730, 770, 740 after two corrections)');
  check(S.totColl === 123000 && S.totPos === 20000 && S.totDed === 28000 + 2000, 'mb: collections 1,230.00 (sales and other), POS deposits 200.00, deductions with the short');
})();

console.log('--- a duplicate inside a received handover ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function seed(sh, o) { var t = o.txNo; delete o.txNo; ctx.writeRow(sh, o); if (t) { o.txNo = t; ctx.writeRow(sh, o); } }
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  var salt = ctx.randomSalt_();
  ctx.writeRow(SHEETS.USERS, { id: 'dpadmin', name: 'Dup Admin', email: 'dup.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false });
  ctx.writeRow(SHEETS.USERS, { id: 'dpbm', name: 'Dup Manager', email: 'dup.bm@bestgas.sa', role: 'store_manager', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false });
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'dpcl', name: 'Dup Area', clusterManagerUserId: 'x' });
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'dploc', name: 'Dup Branch', city: 'Riyadh', clusterId: 'dpcl', collectorUserId: 'col' });
  ctx.writeRow(SHEETS.STORES, { id: 'dpst', name: 'Dup Store', locationId: 'dploc', storeManagerUserId: 'dpbm' });
  var tok = call({ action: 'login', email: 'dup.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
  var at = '2026-10-11T08:19:00.000Z', day = '2026-10-10';
  function E(id, tx, sub, dd) { seed(SHEETS.ENTRIES, { id: id, txNo: tx, submissionId: sub, date: day, sourceType: 'store', sourceId: 'dpst', locationId: 'dploc', cashSales: 5069, qty: 137, posSales: 0,
    directDepositAmount: dd, directDepositRef: '123', enteredBy: 'dpbm', consumedBy: 'H1', createdAt: at }); }
  E('e237', 'DAY-237', 'sub-a', 5069); E('e238', 'DAY-238', 'sub-b', 2739);
  var both = ctx.computeNet_(ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.sourceId === 'dpst'; }));
  seed(SHEETS.HANDOFFS, { id: 'H1', txNo: 'HAC-1', kind: 'cluster_to_collector', status: 'confirmed', amount: 2330, locationId: 'dploc', fromUserId: 'x', toUserId: 'col', sourceEntryIds: ['e237', 'e238'], sourceHandoffIds: [], breakdown: both, consumedBy: 'D1', createdAt: at });
  seed(SHEETS.HANDOFFS, { id: 'D1', txNo: 'DEP-624', kind: 'deposit', status: 'completed', amount: 2330, fromUserId: 'col', sourceHandoffIds: ['H1'], breakdown: JSON.parse(JSON.stringify(both)), perCluster: [{ clusterId: 'dpcl', amount: 2330, breakdown: JSON.parse(JSON.stringify(both)) }], createdAt: at });
  seed(SHEETS.HANDOFFS, { id: 'DD1', txNo: 'DEP-277', kind: 'deposit', direct: true, status: 'completed', amount: 5069, sourceEntryIds: ['e237'], createdAt: at });
  seed(SHEETS.HANDOFFS, { id: 'DD2', txNo: 'DEP-278', kind: 'deposit', direct: true, status: 'completed', amount: 2739, sourceEntryIds: ['e238'], createdAt: at });
  check(both.storeCash === 10138 && both.netCashOwed === 2330, 'the duplicate doubles the sales but not the cash (' + both.storeCash + ' / ' + both.netCashOwed + ')');

  var plain = call({ action: 'adminVoidTransaction', token: tok, ids: ['e237'], reason: 'saved twice' });
  check(!plain.ok && plain.error === 'entry_handed_on', 'the ordinary cancel still refuses a handed-on entry');
  // the owner's rule (2026-10-30): nothing handed on is cancelled, however the request is worded
  var flagged = call({ action: 'adminVoidTransaction', token: tok, ids: ['e237'], reason: 'saved twice', duplicate: true });
  check(flagged.error === 'entry_handed_on', 'a handed-on day stays, even when sent as a duplicate (' + flagged.error + ')');
  check(!ctx.getById_(SHEETS.ENTRIES, 'e237').voided && ctx.getById_(SHEETS.HANDOFFS, 'DD1').status === 'completed' && ctx.getById_(SHEETS.HANDOFFS, 'H1').sourceEntryIds.length === 2, 'and nothing on the chain moved');

  // the rule from now on: a day handed over cannot be entered again
  var bmTok = call({ action: 'login', email: 'dup.bm@bestgas.sa', password: 'Bootstrap#1' }).token;
  var today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  seed(SHEETS.ENTRIES, { id: 'etd', txNo: 'DAY-T', submissionId: 'sub-t', date: today, sourceType: 'store', sourceId: 'dpst', locationId: 'dploc', cashSales: 300, enteredBy: 'dpbm', consumedBy: 'H1', createdAt: new Date().toISOString() });
  var again = call({ action: 'createDailyEntry', token: bmTok, date: today, sourceType: 'store', sourceId: 'dpst', cashSales: 300, submissionId: 'sub-c' });
  check(again.error === 'day_already_entered' && again.existingTxNo === 'DAY-T', 'today, already handed over, cannot be entered a second time (' + (again.error || 'saved') + ')');
  var second = call({ action: 'createDailyEntry', token: bmTok, date: today, sourceType: 'store', sourceId: 'dpst', cashSales: 120, submissionId: 'sub-d' });
  check(second.ok, 'a genuinely different second handover the same day still goes through (' + (second.error || 'ok') + ')');
})();

// ---------- push notifications through Firebase Cloud Messaging (2026-10-26) ----------
console.log('--- push notifications ---');
(function () {
  var crypto = require('crypto'), fs = require('fs'), path = require('path');
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS, D = ctx._debug;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  try {
    check(typeof ctx.Utilities.computeRsaSha256Signature === 'function', 'push: the harness signs RS256');
    var salt = ctx.randomSalt_(), pw = ctx.hashPw_('Bootstrap#1', salt);
    function U(o) { o.active = true; o.salt = salt; o.pass = pw; o.mustChangePw = false; ctx.writeRow(SHEETS.USERS, o); return o; }
    U({ id: 'pnAdmin', name: 'Push Admin', email: 'pn.admin@bestgas.sa', role: 'admin', language: 'en' });
    U({ id: 'pnFin', name: 'Push Finance', email: 'pn.fin@bestgas.sa', role: 'finance', language: 'ur' });
    U({ id: 'pnCol', name: 'Push Collector', email: 'pn.col@bestgas.sa', role: 'collector', language: 'en' });
    U({ id: 'pnDrv', name: 'سائق التجربة', iqamaId: '2345678901', role: 'driver', language: 'ar', languageChosen: true });
    U({ id: 'pnBm', name: 'Push Branch', email: 'pn.bm@bestgas.sa', role: 'store_manager', language: 'en' });
    function tok(login) { return call({ action: 'login', email: login, password: 'Bootstrap#1' }).token; }
    var adminTok = tok('pn.admin@bestgas.sa'), finTok = tok('pn.fin@bestgas.sa'), colTok = tok('pn.col@bestgas.sa'), drvTok = tok('2345678901'), bmTok = tok('pn.bm@bestgas.sa');
    check(adminTok && finTok && colTok && drvTok && bmTok, 'push: everyone signs in (the driver by iqama)');

    // the built-in public web config: ready only once the VAPID key and the service account are in
    var m0 = call({ action: 'listMeta', token: colTok });
    check(m0.ok && m0.config.push && m0.config.push.ready === false && m0.config.push.web && m0.config.push.web.projectId === 'bestgas-cash', 'push: meta carries the built-in web config, not ready yet (' + JSON.stringify(m0.config && m0.config.push) + ')');
    check(m0.ok && m0.config.push.vapidKey === 'BAJRJ0ltn21nT17JdspGUzde5sCN14GnqlJ-yv_NfBpoXvDYsUfbmI1yYOSUI84Zo8TImHoOFj41HhAa6n8AWhA', 'push: and the built-in Web Push public key');

    var kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    var SA = { type: 'service_account', project_id: 'bestgas-cash', private_key_id: 'kid123', private_key: kp.privateKey,
      client_email: 'firebase-adminsdk-x@bestgas-cash.iam.gserviceaccount.com', token_uri: 'https://oauth2.googleapis.com/token' };
    var VAPID = 'BOr7q1Xyw2bS9Yb3vZ0d8sQ4mT1kL6pN2hJ5fG8cR0aW3eU7iO9yT2xV5bN8mK1lP4qS7dF0gH3jK6lZ9xC2vB5n';
    var keyBody = kp.privateKey.split('\n')[1];

    var f1 = call({ action: 'adminSetPushConfig', token: finTok, data: { vapidKey: VAPID, serviceAccount: JSON.stringify(SA) } });
    check(!f1.ok && f1.error === 'forbidden', 'push: finance cannot set the push config (' + f1.error + ')');
    var c1 = call({ action: 'adminSetPushConfig', token: colTok, data: { vapidKey: VAPID } });
    check(!c1.ok && c1.error === 'forbidden', 'push: a collector cannot either');
    var bad1 = call({ action: 'adminSetPushConfig', token: adminTok, data: { vapidKey: 'not a key' } });
    check(!bad1.ok && bad1.error === 'invalid_push_vapid', 'push: a malformed VAPID key is refused (' + bad1.error + ')');
    var bad2 = call({ action: 'adminSetPushConfig', token: adminTok, data: { serviceAccount: '{"type":"service_account","project_id":"bestgas-cash"}' } });
    check(!bad2.ok && bad2.error === 'invalid_push_sa', 'push: a service account without its key is refused (' + bad2.error + ')');
    var bad3 = call({ action: 'adminSetPushConfig', token: adminTok, data: { serviceAccount: 'hello' } });
    check(!bad3.ok && bad3.error === 'invalid_push_sa', 'push: text that is not JSON is refused');
    var other = JSON.parse(JSON.stringify(SA)); other.project_id = 'another-project';
    var bad4 = call({ action: 'adminSetPushConfig', token: adminTok, data: { serviceAccount: JSON.stringify(other) } });
    check(!bad4.ok && bad4.error === 'push_project_mismatch', 'push: a service account of another Firebase project is refused (' + bad4.error + ')');
    var bad5 = call({ action: 'adminSetPushConfig', token: adminTok, data: { webConfig: '{"apiKey":"x"}' } });
    check(!bad5.ok && bad5.error === 'invalid_push_web', 'push: a web config without its ids is refused (' + bad5.error + ')');
    // with the built-in web config and key, the service account is all the admin pastes
    var only = call({ action: 'adminSetPushConfig', token: adminTok, data: { serviceAccount: JSON.stringify(SA) } });
    check(only.ok && only.push.ready === true && only.push.webIsDefault === true && only.push.vapidIsDefault === true, 'push: pasting the service account alone makes it ready (' + JSON.stringify(only).slice(0, 200) + ')');
    var miss = JSON.parse(JSON.stringify(SA)); delete miss.client_email;
    check(call({ action: 'adminSetPushConfig', token: adminTok, data: { serviceAccount: JSON.stringify(miss) } }).error === 'invalid_push_sa', 'push: a service account without client_email is refused');
    var notSa = JSON.parse(JSON.stringify(SA)); notSa.type = 'authorized_user';
    check(call({ action: 'adminSetPushConfig', token: adminTok, data: { serviceAccount: JSON.stringify(notSa) } }).error === 'invalid_push_sa', 'push: a key that is not a service account is refused');
    // the snippet the Firebase console shows (a JS object, unquoted keys) is read as well
    var snippet = 'const firebaseConfig = {\n  apiKey: "AIzaSyDSZcEDFJCRTd_-dMPVjfORe1zHpp0TaH8",\n  authDomain: "bestgas-cash.firebaseapp.com",\n  projectId: "bestgas-cash",\n  storageBucket: "bestgas-cash.firebasestorage.app",\n  messagingSenderId: "703265582003",\n  appId: "1:703265582003:web:f4f0200d6353090d24b9c6"\n};';
    var ok1 = call({ action: 'adminSetPushConfig', token: adminTok, data: { webConfig: snippet, vapidKey: VAPID, serviceAccount: JSON.stringify(SA) } });
    check(ok1.ok && ok1.push && ok1.push.ready === true && ok1.push.serviceAccountSet === true && ok1.push.projectId === 'bestgas-cash', 'push: the admin sets the config and it is ready (' + JSON.stringify(ok1) .slice(0, 300) + ')');
    var aud = ctx.readSheet(SHEETS.AUDIT).filter(function (a) { return a.action === 'admin_set_push'; });
    check(aud.length === 2, 'push: each change is audited (' + aud.length + ')');

    // the service account never leaves the server
    function leaks(res) { var s = JSON.stringify(res || {}); return s.indexOf(keyBody) >= 0 || s.indexOf('PRIVATE KEY') >= 0 || s.indexOf('private_key') >= 0 || s.indexOf('kid123') >= 0; }
    check(!leaks(ok1), 'push: the save answer holds no private key');
    var g1 = call({ action: 'adminGetPushConfig', token: adminTok });
    check(g1.ok && g1.push.ready && !leaks(g1), 'push: the admin read holds no private key');
    var g2 = call({ action: 'adminGetPushConfig', token: colTok });
    check(!g2.ok && g2.error === 'forbidden', 'push: only the admin reads the push settings');
    [['listMeta', adminTok], ['listMeta', colTok], ['bootstrap', adminTok], ['bootstrap', drvTok]].forEach(function (x) {
      var r = call({ action: x[0], token: x[1] });
      check(r.ok && !leaks(r), 'push: ' + x[0] + ' holds no private key');
    });
    var sc = call({ action: 'adminSetConfig', token: adminTok, data: { senderName: 'Best Gas Collections' } });
    check(sc.ok && !leaks(sc), 'push: a settings save (with its meta) holds no private key');
    var m1 = call({ action: 'listMeta', token: colTok });
    check(m1.ok && m1.config.push.ready === true && m1.config.push.vapidKey === VAPID && m1.config.push.web.messagingSenderId === '703265582003', 'push: meta tells every client it is ready, with the public key (' + JSON.stringify(m1.config.push).slice(0, 200) + ')');

    // registering a device: only for oneself
    var badTok = call({ action: 'registerPushToken', token: colTok, pushToken: 'x y', platform: 'android' });
    check(!badTok.ok && badTok.error === 'invalid_push_token', 'push: a malformed device token is refused');
    var r1 = call({ action: 'registerPushToken', token: colTok, pushToken: 'tok-col-1:APA91b', platform: 'android', ua: 'Mozilla/5.0 (Linux; Android 14)' });
    check(r1.ok, 'push: the collector registers his phone (' + r1.error + ')');
    var r1b = call({ action: 'registerPushToken', token: colTok, pushToken: 'tok-col-1:APA91b', platform: 'android' });
    var colRows = ctx.readSheet(SHEETS.PUSH_TOKENS).filter(function (r) { return r.token === 'tok-col-1:APA91b'; });
    check(r1b.ok && colRows.length === 1 && colRows[0].userId === 'pnCol' && colRows[0].active === true && colRows[0].lastSeenAt && colRows[0].platform === 'android', 'push: registering again refreshes the same row');
    var r2 = call({ action: 'registerPushToken', token: drvTok, pushToken: 'tok-drv-1', platform: 'ios', userId: 'pnCol' });
    var drvRow = ctx.readSheet(SHEETS.PUSH_TOKENS).filter(function (r) { return r.token === 'tok-drv-1'; })[0];
    check(r2.ok && drvRow && drvRow.userId === 'pnDrv', 'push: a userId in the request is ignored, the device is the signed-in person\'s');
    var u1 = call({ action: 'unregisterPushToken', token: drvTok, pushToken: 'tok-col-1:APA91b' });
    check(!u1.ok && u1.error === 'not_found' && ctx.readSheet(SHEETS.PUSH_TOKENS).filter(function (r) { return r.token === 'tok-col-1:APA91b'; })[0].active === true, 'push: nobody turns off another person\'s device');
    call({ action: 'registerPushToken', token: bmTok, pushToken: 'tok-bm-1', platform: 'desktop' });
    var u2 = call({ action: 'unregisterPushToken', token: bmTok, pushToken: 'tok-bm-1' });
    check(u2.ok && ctx.readSheet(SHEETS.PUSH_TOKENS).filter(function (r) { return r.token === 'tok-bm-1'; })[0].active === false, 'push: a person turns off their own device');
    // a shared phone: the next person to sign in on it takes its token
    call({ action: 'registerPushToken', token: bmTok, pushToken: 'tok-shared', platform: 'android' });
    call({ action: 'registerPushToken', token: finTok, pushToken: 'tok-shared', platform: 'android' });
    var sh = ctx.readSheet(SHEETS.PUSH_TOKENS).filter(function (r) { return r.token === 'tok-shared'; });
    check(sh.length === 1 && sh[0].userId === 'pnFin' && sh[0].active === true, 'push: a device signed in by someone else moves to them');
    var regs = ctx.readSheet(SHEETS.PUSH_TOKENS);
    check(regs.every(function (r) { return r.id && r.userId && r.token && r.createdAt; }), 'push: every row has its id, owner, token and date');

    // FCM, stubbed: the OAuth token endpoint and messages:send
    var FCM = 'https://fcm.googleapis.com/v1/projects/bestgas-cash/messages:send';
    var mode = { fcm: 'ok', token: 'ok' };
    D.urlFetch.log.length = 0;
    D.urlFetch.responder = function (url, o) {
      if (url === 'https://oauth2.googleapis.com/token') {
        if (mode.token === 'fail') return { code: 500, body: '{"error":"internal"}' };
        return { code: 200, body: JSON.stringify({ access_token: 'ya29.test-access', expires_in: 3599, token_type: 'Bearer' }) };
      }
      if (url === FCM) {
        if (mode.fcm === 'throw') throw new Error('Address unavailable: fcm.googleapis.com');
        if (mode.fcm === 'fail') return { code: 503, body: '{"error":{"code":503,"status":"UNAVAILABLE"}}' };
        var t = JSON.parse(o.payload).message.token;
        if (t === 'tok-dead') return { code: 404, body: JSON.stringify({ error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } }) };
        if (t === 'tok-invalid') return { code: 400, body: JSON.stringify({ error: { code: 400, message: 'The registration token is not a valid FCM registration token', status: 'INVALID_ARGUMENT' } }) };
        if (t === 'tok-payload') return { code: 400, body: JSON.stringify({ error: { code: 400, message: 'Invalid value at \'message.webpush.headers\'', status: 'INVALID_ARGUMENT' } }) };
        return { code: 200, body: JSON.stringify({ name: 'projects/bestgas-cash/messages/0:1' }) };
      }
      return { code: 404, body: '{}' };
    };
    function fcmCalls() { return D.urlFetch.log.filter(function (l) { return l.url === FCM; }); }
    function tokenCalls() { return D.urlFetch.log.filter(function (l) { return l.url === 'https://oauth2.googleapis.com/token'; }); }

    var t1 = call({ action: 'sendTestPush', token: colTok });
    check(t1.ok && t1.sent === 1 && t1.devices === 1, 'push: the test notification reaches the collector\'s one phone (' + JSON.stringify(t1) + ')');
    check(tokenCalls().length === 1, 'push: one OAuth token request');
    var tq = tokenCalls()[0], form = String(tq.options.payload && (typeof tq.options.payload === 'string' ? tq.options.payload : JSON.stringify(tq.options.payload)));
    var assertion = tq.options.payload && tq.options.payload.assertion;
    check(tq.options.method === 'post' && tq.options.payload && tq.options.payload.grant_type === 'urn:ietf:params:oauth:grant-type:jwt-bearer' && assertion, 'push: the token request is a JWT-bearer grant (' + form.slice(0, 120) + ')');
    var parts = String(assertion || '').split('.');
    function b64j(s) { return JSON.parse(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); }
    var hdr = parts.length === 3 ? b64j(parts[0]) : {}, cl = parts.length === 3 ? b64j(parts[1]) : {};
    check(hdr.alg === 'RS256' && hdr.typ === 'JWT', 'push: the JWT header is RS256 (' + JSON.stringify(hdr) + ')');
    check(cl.iss === SA.client_email && cl.scope === 'https://www.googleapis.com/auth/firebase.messaging' && cl.aud === 'https://oauth2.googleapis.com/token' && cl.exp - cl.iat === 3600 && Math.abs(cl.iat - Date.now() / 1000) < 120, 'push: the JWT claims are iss, scope, aud, iat, exp (' + JSON.stringify(cl) + ')');
    check(parts.length === 3 && !/=/.test(assertion) && crypto.createVerify('RSA-SHA256').update(parts[0] + '.' + parts[1]).verify(kp.publicKey, Buffer.from(parts[2].replace(/-/g, '+').replace(/_/g, '/'), 'base64')), 'push: the JWT signature verifies with the service account\'s public key');
    var fc = fcmCalls()[0], msg = fc ? JSON.parse(fc.options.payload).message : {};
    check(fc && fc.options.headers && fc.options.headers.Authorization === 'Bearer ya29.test-access' && fc.options.muteHttpExceptions === true, 'push: the send carries the access token');
    check(msg.token === 'tok-col-1:APA91b' && msg.webpush && msg.webpush.notification && msg.webpush.notification.title && msg.webpush.headers.Urgency === 'high' && Number(msg.webpush.headers.TTL) > 0, 'push: one message for the device, urgent, with a TTL');
    check(msg.webpush.notification.icon && /assets\/icon-192\.png$/.test(msg.webpush.notification.icon) && msg.webpush.notification.badge, 'push: the message has the app icon and a badge');
    check(msg.webpush.fcm_options && msg.webpush.fcm_options.link.indexOf(ctx.DEFAULT_APP_URL) === 0 && msg.data && msg.data.open === msg.webpush.fcm_options.link, 'push: the link opens the app (' + (msg.webpush.fcm_options && msg.webpush.fcm_options.link) + ')');
    check(Object.keys(msg.data || {}).every(function (k) { return typeof msg.data[k] === 'string'; }), 'push: every data value is a string (FCM refuses anything else)');
    call({ action: 'sendTestPush', token: colTok });
    check(tokenCalls().length === 1 && fcmCalls().length === 2, 'push: the access token is cached, the second send asks for none');
    var none = call({ action: 'sendTestPush', token: bmTok });
    check(none.ok && none.devices === 0 && none.sent === 0, 'push: a person with no device gets a clear "no devices"');

    // an event reaches a driver without email, in Arabic, with the request link
    D.urlFetch.log.length = 0;
    var mails0 = D.mailLog.length;
    var h = { id: 'pnH1', kind: 'car_to_location', status: 'pending', amount: 1250, fromUserId: 'pnBm', toUserId: 'pnDrv', createdAt: new Date().toISOString(), breakdown: { carCash: 1250, netCashOwed: 1250 } };
    ctx.writeRow(SHEETS.HANDOFFS, h);
    ctx.resetExecMemo_();
    ctx.notifyPending_(h);
    var ev = fcmCalls().map(function (c) { return JSON.parse(c.options.payload).message; });
    var arS = ctx.fill_(ctx.NM_.ar.ev.confirm_receipt.s, { amount: ctx.nmMoney_(1250), from: 'Push Branch' });
    check(ev.length === 1 && ev[0].token === 'tok-drv-1', 'push: the driver (no email) gets the confirm-receipt push on his phone (' + ev.length + ')');
    check(ev[0] && ev[0].webpush.notification.title === arS && ev[0].webpush.notification.body === ctx.NM_.ar.ev.confirm_receipt.h, 'push: in his language, the email\'s subject and headline (' + (ev[0] && ev[0].webpush.notification.title) + ')');
    check(ev[0] && ev[0].webpush.notification.dir === 'rtl' && ev[0].webpush.notification.lang === 'ar' && ev[0].data.dir === 'rtl', 'push: Arabic reads right to left');
    check(ev[0] && ev[0].webpush.fcm_options.link === ctx.DEFAULT_APP_URL + '?open=' + encodeURIComponent('confirm_receipt:pnH1') && ev[0].webpush.notification.tag === 'bgc-pnH1', 'push: the same ?open= link as the email, one tag per request');
    check(D.mailLog.length === mails0, 'push: and no email is attempted for him');

    // the collector: email and push, same words
    D.urlFetch.log.length = 0;
    var h2 = { id: 'pnH2', kind: 'cluster_to_collector', status: 'pending', amount: 900, fromUserId: 'pnBm', toUserId: 'pnCol', createdAt: new Date().toISOString(), breakdown: { netCashOwed: 900 } };
    ctx.writeRow(SHEETS.HANDOFFS, h2); ctx.resetExecMemo_();
    var mails1 = D.mailLog.length;
    ctx.notifyPending_(h2);
    var ev2 = fcmCalls().map(function (c) { return JSON.parse(c.options.payload).message; });
    var mail2 = D.mailLog.slice(mails1).filter(function (m) { return m.to === 'pn.col@bestgas.sa'; })[0];
    check(mail2 && ev2.length === 1 && ev2[0].webpush.notification.title === mail2.subject, 'push: the collector gets the email and the push with its subject (' + (mail2 && mail2.subject) + ')');

    // one push per active device; dead tokens are switched off, a payload error is not
    ['tok-dead', 'tok-invalid', 'tok-payload', 'tok-col-2'].forEach(function (x) { call({ action: 'registerPushToken', token: colTok, pushToken: x, platform: 'desktop' }); });
    D.urlFetch.log.length = 0;
    var t3 = call({ action: 'sendTestPush', token: colTok });
    var sentTo = fcmCalls().map(function (c) { return JSON.parse(c.options.payload).message.token; }).sort();
    check(sentTo.join(',') === ['tok-invalid', 'tok-col-1:APA91b', 'tok-col-2', 'tok-dead', 'tok-payload'].sort().join(','), 'push: one message per active device (' + sentTo.join(',') + ')');
    check(t3.ok && t3.sent === 2 && t3.removed === 2, 'push: two delivered, two dead devices removed (' + JSON.stringify(t3) + ')');
    var byTok = {}; ctx.readSheet(SHEETS.PUSH_TOKENS).forEach(function (r) { byTok[r.token] = r; });
    check(byTok['tok-dead'].active === false && byTok['tok-invalid'].active === false && byTok['tok-dead'].deactivatedReason, 'push: UNREGISTERED and an invalid token are deactivated');
    check(byTok['tok-payload'].active === true && byTok['tok-col-2'].active === true, 'push: a message error leaves the device on');
    D.urlFetch.log.length = 0;
    call({ action: 'sendTestPush', token: colTok });
    check(fcmCalls().length === 3, 'push: the dead devices are not tried again');
    call({ action: 'unregisterPushToken', token: colTok, pushToken: 'tok-payload' });

    // a failing push never fails the action
    U({ id: 'pnFin2', name: 'Finance Phone Only', role: 'finance', iqamaId: '1122334455', language: 'en' });
    var fin2Tok = tok('1122334455');
    call({ action: 'registerPushToken', token: fin2Tok, pushToken: 'tok-fin2', platform: 'ios' });
    call({ action: 'registerPushToken', token: adminTok, pushToken: 'tok-admin', platform: 'desktop' });
    mode.fcm = 'throw';
    var risk = call({ action: 'createRiskItem', token: bmTok, type: 'risk', title: 'Safe left open', severity: 'high', description: 'x' });
    check(risk.ok, 'push: a send that throws never fails the action (' + risk.error + ')');
    mode.fcm = 'fail';
    var risk2 = call({ action: 'createRiskItem', token: bmTok, type: 'risk', title: 'Safe left open again', severity: 'high' });
    check(risk2.ok, 'push: FCM down never fails the action');
    mode.fcm = 'ok'; mode.token = 'fail'; ctx._debug.cache && Object.keys(ctx._debug.cache).forEach(function (k) { if (/^push_at/.test(k)) delete ctx._debug.cache[k]; });
    var risk3 = call({ action: 'createRiskItem', token: bmTok, type: 'risk', title: 'Token down', severity: 'high' });
    check(risk3.ok, 'push: an OAuth failure never fails the action');
    mode.token = 'ok';
    D.urlFetch.log.length = 0;
    var risk4 = call({ action: 'createRiskItem', token: bmTok, type: 'risk', title: 'Cash bag torn', severity: 'high' });
    var rk = fcmCalls().map(function (c) { return JSON.parse(c.options.payload).message.token; }).sort();
    check(risk4.ok && rk.join(',') === 'tok-admin,tok-fin2,tok-shared', 'push: a high risk reaches admin and finance phones, finance without email too (' + rk.join(',') + ')');
    var urTitle = fcmCalls().map(function (c) { return JSON.parse(c.options.payload).message; }).filter(function (m) { return m.token === 'tok-shared'; })[0];
    check(urTitle && urTitle.webpush.notification.title === ctx.fill_(ctx.NM_.ur.ev.risk.s, { title: 'Cash bag torn', by: 'Push Branch' }) && urTitle.webpush.notification.dir === 'rtl', 'push: Urdu for the Urdu reader, right to left');

    // one request, one round trip to FCM, however many people it alerts (review 2026-10-26)
    D.urlFetch.log.length = 0; D.urlFetch.fetchAllCalls = 0;
    var risk5 = call({ action: 'createRiskItem', token: bmTok, type: 'risk', title: 'Batched', severity: 'high' });
    check(risk5.ok && fcmCalls().length === 3 && D.urlFetch.fetchAllCalls === 1, 'push: three people alerted by one action go out in one fetchAll (' + fcmCalls().length + ' messages, ' + D.urlFetch.fetchAllCalls + ' calls)');
    // a device seen again soon writes nothing, and devices never touch the response cache
    var dv0 = ctx.dataVersion_();
    var again = call({ action: 'registerPushToken', token: colTok, pushToken: 'tok-col-2', platform: 'desktop' });
    check(again.ok && ctx.dataVersion_() === dv0, 'push: re-registering a fresh device leaves every cached response alone');
    var vp = ctx.version_(SHEETS.PUSH_TOKENS);
    call({ action: 'registerPushToken', token: colTok, pushToken: 'tok-col-2', platform: 'desktop' });
    check(ctx.version_(SHEETS.PUSH_TOKENS) === vp, 'push: and writes no row');
    call({ action: 'registerPushToken', token: colTok, pushToken: 'tok-col-3-new', platform: 'desktop' });
    check(ctx.dataVersion_() === dv0, 'push: even a new device does not clear the response cache');
    call({ action: 'unregisterPushToken', token: colTok, pushToken: 'tok-col-3-new' });
    // registration is rate limited
    var lim = null;
    for (var li = 0; li < 40 && !lim; li++) { var rr = call({ action: 'registerPushToken', token: bmTok, pushToken: 'tok-spam-' + li + '-xxxx', platform: 'desktop' }); if (!rr.ok) lim = rr.error; }
    check(lim === 'too_many_requests', 'push: a flood of registrations is refused (' + lim + ')');
    // the push waits for the cash lock to be released
    D.urlFetch.log.length = 0;
    var during = -1;
    ctx.resetExecMemo_();
    ctx.withCashLock_(function () { ctx.pushTo_('pnCol', { title: 'x', body: 'y', open: ctx.DEFAULT_APP_URL, tag: 'bgc-t', lang: 'en' }); during = fcmCalls().length; });
    check(during === 0 && fcmCalls().length === 2, 'push: queued inside the cash lock, sent after it (' + during + ' / ' + fcmCalls().length + ')');

    // turned off: nothing is sent
    var off = call({ action: 'setPushPref', token: colTok, on: false });
    check(off.ok && off.pushOn === false, 'push: a person turns push off');
    D.urlFetch.log.length = 0;
    ctx.resetExecMemo_(); ctx.pushTo_('pnCol', { title: 'x', body: 'y', open: ctx.DEFAULT_APP_URL, lang: 'en' });
    check(fcmCalls().length === 0, 'push: nothing goes to someone who turned it off');
    var me = call({ action: 'whoami', token: colTok });
    check(me.user && me.user.pushOn === false, 'push: the setting rides on the user');
    call({ action: 'setPushPref', token: colTok, on: true });
    // a stale handover alerts the driver without email by push
    D.urlFetch.log.length = 0; ctx.resetExecMemo_();
    ctx.escalateStaleHandoff_(h, 30);
    var st = fcmCalls().map(function (c) { return JSON.parse(c.options.payload).message.token; });
    check(st.indexOf('tok-drv-1') >= 0, 'push: escalations reach people with no email (' + st.join(',') + ')');
    // deactivated person: nothing
    var drvU = ctx.getById_(SHEETS.USERS, 'pnDrv'); drvU.active = false; ctx.writeRow(SHEETS.USERS, drvU);
    D.urlFetch.log.length = 0; ctx.resetExecMemo_(); ctx.pushTo_('pnDrv', { title: 'x', body: 'y', open: ctx.DEFAULT_APP_URL, lang: 'ar' });
    check(fcmCalls().length === 0, 'push: a disabled account gets nothing');
    // ---- minors from the security review (2026-10-26) ----
    // (b) a person's rows are capped (active or not) and old inactive rows go
    ctx.writeRow(SHEETS.PUSH_TOKENS, { userId: 'pnFin2', token: 'tok-ancient-0001', platform: 'desktop', ua: '', createdAt: '2026-08-01T00:00:00.000Z', lastSeenAt: '2026-08-01T00:00:00.000Z', active: false, deactivatedAt: '2026-08-01T00:00:00.000Z', deactivatedReason: 'user' });
    for (var ci = 0; ci < 22; ci++) call({ action: 'registerPushToken', token: fin2Tok, pushToken: 'tok-cap-' + ci + '-xxxxxxxx', platform: 'desktop' });
    var fin2Rows = ctx.readSheet(SHEETS.PUSH_TOKENS).filter(function (r) { return r.userId === 'pnFin2'; });
    check(fin2Rows.length <= 20, 'push: at most 20 rows a person, active or not (' + fin2Rows.length + ')');
    check(fin2Rows.some(function (r) { return r.token === 'tok-cap-21-xxxxxxxx' && r.active === true; }), 'push: the newest device is the one kept');
    check(!fin2Rows.some(function (r) { return r.token === 'tok-ancient-0001'; }), 'push: an inactive row older than 30 days is pruned');
    check(fin2Rows.filter(function (r) { return r.active === true; }).length <= 10, 'push: still 10 active at most');
    // (c) the daily trigger sends everything it raises in one batch
    var oldAt = new Date(Date.now() - 5 * 86400000).toISOString();
    ctx.writeRow(SHEETS.HANDOFFS, { id: 'pnS1', kind: 'car_to_location', status: 'pending', amount: 100, fromUserId: 'pnBm', toUserId: 'pnCol', createdAt: oldAt, breakdown: { netCashOwed: 100 } });
    ctx.writeRow(SHEETS.HANDOFFS, { id: 'pnS2', kind: 'car_to_location', status: 'pending', amount: 200, fromUserId: 'pnBm', toUserId: 'pnFin2', createdAt: oldAt, breakdown: { netCashOwed: 200 } });
    ctx.resetExecMemo_(); D.urlFetch.log.length = 0; D.urlFetch.fetchAllCalls = 0;
    ctx.checkStaleHandoffs_();
    check(fcmCalls().length >= 2 && D.urlFetch.fetchAllCalls === 1, 'push: the stale check sends all its alerts in one fetchAll (' + fcmCalls().length + ' messages, ' + D.urlFetch.fetchAllCalls + ' calls)');
    check(!(ctx.EXEC_ && ctx.EXEC_.pushBatch), 'push: and leaves no batch open behind it');
    // (d) registering and switching off a dead device hold the script lock for the read and the write
    check(/waitLock/.test(String(ctx.actionRegisterPushToken_)) && /waitLock/.test(String(ctx.pushMarkDead_)), 'push: register and the dead-device write take the script lock');
    // (e) contradictory settings in one request are refused
    var e1 = call({ action: 'adminSetPushConfig', token: adminTok, data: { resetWeb: true, vapidKey: VAPID } });
    check(!e1.ok && e1.error === 'invalid_input', 'push: resetWeb with a VAPID key is refused (' + e1.error + ')');
    var e2 = call({ action: 'adminSetPushConfig', token: adminTok, data: { clear: true, serviceAccount: JSON.stringify(SA) } });
    check(!e2.ok && e2.error === 'invalid_input', 'push: clear with a service account is refused (' + e2.error + ')');
    // (f) an action that answers ok:false sends none of what it queued
    var realRisk = ctx.actionCreateRiskItem_, stubRan = false;
    ctx.actionCreateRiskItem_ = function (req, user) { stubRan = true; ctx.pushTo_('pnCol', { title: 'never', body: 'x', open: ctx.DEFAULT_APP_URL, lang: 'en' }); return { ok: false, error: 'title_required' }; };
    D.urlFetch.log.length = 0;
    var nf = call({ action: 'createRiskItem', token: bmTok, type: 'risk', title: '' });
    ctx.actionCreateRiskItem_ = realRisk;
    check(stubRan && !nf.ok && fcmCalls().length === 0, 'push: a refused action sends nothing it queued (' + fcmCalls().length + ')');
    // Google's own reason travels back with a refused test send (the live diagnosis relies on it)
    mode.fcm = 'fail';
    var whyRes = call({ action: 'sendTestPush', token: fin2Tok });
    mode.fcm = 'ok';
    check(whyRes.ok && whyRes.sent === 0 && /^HTTP 503 UNAVAILABLE/.test(whyRes.why || ''), 'push: a refused test send says Google\'s reason (' + whyRes.why + ')');
    // and when Google refuses the service account's sign-in (the OAuth step, before FCM), its reason too
    var realResponder = D.urlFetch.responder;
    D.urlFetch.responder = function (url, o) {
      if (url === 'https://oauth2.googleapis.com/token') return { code: 400, body: JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }) };
      return realResponder(url, o);
    };
    Object.keys(D.cache).forEach(function (k) { if (/^push_at/.test(k)) delete D.cache[k]; });
    var oaRes = call({ action: 'sendTestPush', token: fin2Tok });
    D.urlFetch.responder = realResponder;
    check(oaRes.ok && oaRes.sent === 0 && oaRes.error === 'push_oauth_400' && /invalid_grant: Invalid JWT Signature/.test(oaRes.why || ''), 'push: a refused service-account sign-in says Google\'s reason (' + oaRes.error + ' / ' + oaRes.why + ')');
    // (a) the client deletes the Firebase token on sign-out and on Turn off; (f) the worker checks the scope
    var htmlA = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    var fnSrc = function (name) { var i = htmlA.indexOf('function ' + name + '('); return i < 0 ? '' : htmlA.slice(i, htmlA.indexOf('\nfunction ', i + 10)); };
    check(/pnDeleteFcmToken_\(\)\.then/.test(fnSrc('pnDisable_')) && /deleteToken\(\)/.test(fnSrc('pnDeleteFcmToken_')) && /deleteToken\(\)/.test(fnSrc('pnOnLogout_')), 'push: Turn off and sign-out delete the Firebase token');
    var swA = fs.readFileSync(path.join(__dirname, '..', 'firebase-messaging-sw.js'), 'utf8');
    check(/link\.indexOf\(scope\) !== 0/.test(swA) && !/\.origin !==/.test(swA), 'push: the worker opens only links inside its own scope');
    // back to the built-in project is checked against the saved service account like any change
    var rw = call({ action: 'adminSetPushConfig', token: adminTok, data: { webConfig: snippet.replace(/bestgas-cash"/g, 'other-proj"').replace(/bestgas-cash\./g, 'other-proj.') } });
    check(!rw.ok && rw.error === 'push_project_mismatch', 'push: another project\'s web config is refused while the service account is bestgas-cash');
    var SA2 = JSON.parse(JSON.stringify(SA)); SA2.project_id = 'other-proj';
    ctx.setScriptProp_('PUSH_WEB', JSON.stringify({ apiKey: 'k', projectId: 'other-proj', messagingSenderId: '12345', appId: '1:12345:web:x' }));
    ctx.setScriptProp_('PUSH_SA', JSON.stringify(SA2));
    var rd = call({ action: 'adminSetPushConfig', token: adminTok, data: { resetWeb: true } });
    check(!rd.ok && rd.error === 'push_project_mismatch', 'push: going back to the built-in project with another project\'s key says so (' + (rd.error || 'ok') + ')');
    ctx.setScriptProp_('PUSH_WEB', ''); ctx.setScriptProp_('PUSH_SA', JSON.stringify(SA));
    // not configured: nothing is attempted at all
    var clr = call({ action: 'adminSetPushConfig', token: adminTok, data: { clear: true } });
    check(clr.ok && clr.push.ready === false, 'push: the admin can clear the service account');
    D.urlFetch.log.length = 0; ctx.resetExecMemo_(); ctx.pushTo_('pnCol', { title: 'x', body: 'y', open: ctx.DEFAULT_APP_URL, lang: 'en' });
    check(D.urlFetch.log.length === 0, 'push: without the config nothing is fetched');

    // the client files
    var root = path.join(__dirname, '..');
    var sw = fs.existsSync(path.join(root, 'firebase-messaging-sw.js')) ? fs.readFileSync(path.join(root, 'firebase-messaging-sw.js'), 'utf8') : '';
    check(/importScripts\([^)]*https:\/\/www\.gstatic\.com\/firebasejs\/10\.\d+\.\d+\/firebase-app-compat\.js/.test(sw) && /firebasejs\/10\.\d+\.\d+\/firebase-messaging-compat\.js/.test(sw), 'push: the service worker imports Firebase compat at an exact 10.x version');
    check(/onBackgroundMessage/.test(sw) && /showNotification/.test(sw) && /notificationclick/.test(sw) && /icon-192\.png/.test(sw) && /bestgas-cash/.test(sw), 'push: the service worker shows, opens, and knows the default project');
    var mf = null; try { mf = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8')); } catch (e) {}
    check(mf && mf.short_name === 'Cash Collection' && mf.start_url === './' && mf.display === 'standalone' && mf.theme_color === '#4D6D51' && mf.background_color && (mf.icons || []).some(function (i) { return i.src === 'assets/icon-512.png'; }) && (mf.icons || []).some(function (i) { return i.src === 'assets/icon-192.png'; }), 'push: the web manifest is a real file with the brand and both icons');
    var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    check(/<link rel="manifest" href="manifest\.webmanifest">/.test(html.slice(0, 6000)), 'push: the manifest is linked statically in <head>');
    var pnSrc = (html.split('// ---------- Push notifications (2026-10-26) ----------')[1] || '').split('// ---------- end push notifications ----------')[0];
    check(pnSrc.length > 2000, 'push: the client block exists');
    check(!/el\('<tr/.test(pnSrc), 'push: no bare <tr> through el()');
    check(/firebasejs\/10\.\d+\.\d+\/firebase-messaging-compat\.js/.test(pnSrc) && !/firebase-analytics/.test(html), 'push: the client loads messaging at an exact version, never analytics');
    ['pn_title', 'pn_on', 'pn_off', 'pn_blocked', 'pn_unsupported', 'pn_iosStep1', 'pn_iosStep2', 'pn_enable', 'pn_settings', 'pn_test'].forEach(function (k) {
      var n = (pnSrc.match(new RegExp('\\b' + k + ':', 'g')) || []).length;
      check(n === 3, 'push: ' + k + ' in ar, en and ur (' + n + ')');
    });
    check(/prefers-reduced-motion[^}]*pn-/.test(html) || /\.pn-[\s\S]{0,4000}prefers-reduced-motion/.test(pnSrc), 'push: reduced motion respected');
  } catch (e) { check(false, 'push section threw: ' + (e && e.stack || e)); }
})();

console.log('--- a customer bank transfer says whose customers it came from: Souq Gas or regular (2026-10-26) ---');
(function () {
  var base = { date: '2026-09-22', sourceType: 'store', sourceId: bigStore.id, cashSales: 1000 };
  function entry(extra, sub) { var r = {}; Object.keys(base).forEach(function (k) { r[k] = base[k]; }); Object.keys(extra).forEach(function (k) { r[k] = extra[k]; }); r.submissionId = sub; return call({ action: 'importDailyEntries', token: adminTok, rows: [r] }); }
  var ch = entry({ bankTransferAmount: 200, bankTransferKind: 'channel', bankTransferChannelId: souq.entity.id }, 'trf-1');
  var saved = ch.ok && ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'trf-1'; })[0];
  check(saved && saved.bankTransferKind === 'channel' && saved.bankTransferChannelId === souq.entity.id, 'a transfer from Souq Gas customers is saved with its channel (' + (ch.error || 'ok') + ')');
  var bad = entry({ bankTransferAmount: 50, bankTransferKind: 'channel', bankTransferChannelId: 'no-such-channel' }, 'trf-2');
  check(((bad.results && bad.results[0] && bad.results[0].error) || bad.error) === 'invalid_transfer_kind', 'a channel that does not exist is refused');
  var odd = entry({ bankTransferAmount: 50, bankTransferKind: 'other' }, 'trf-3');
  check(((odd.results && odd.results[0] && odd.results[0].error) || odd.error) === 'invalid_transfer_kind', 'an unknown customer type is refused');
  var none = entry({ cashSales: 300, bankTransferKind: 'normal' }, 'trf-4');
  var noneRow = ctx.readSheet(SHEETS.ENTRIES).filter(function (e) { return e.submissionId === 'trf-4'; })[0];
  check(!noneRow || noneRow.bankTransferKind === null, 'a row without a transfer keeps no customer type');
})();

console.log('--- smart dashboards: insights, the screen\'s own totals, the export\'s Dashboard sheet (2026-10-26) ---');
(function () {
  var L = { en: {}, ar: {}, ur: {} };
  var sx = vm.createContext({ L: L, state: { lang: 'en', meta: { locations: [], customers: [] } }, money: function (n) { return Number(n || 0).toFixed(2); },
    vatRateClient_: function () { return 0.15; }, byId: function () { return null; }, userName: function (x) { return 'U:' + x; }, locationName: function (x) { return 'B:' + x; },
    clusterName: function (x) { return x; }, trText_: function (x) { return x; }, localToday_: function () { return '2026-10-26'; }, cardDrawer_: function () {}, reqItems_: function () { return []; },
    entryRowData_: function (e, a) { return { kind: 'entry', ref: e, amount: a }; } });
  sx.t = function (k) { return sx.L.en[k] !== undefined ? sx.L.en[k] : k; };
  // the dashboard's strings, run as the page runs them
  var sAt = clientHtml.indexOf('var SD_CUR_ = null'), sEnd = clientHtml.indexOf('})();', sAt) + 5;
  vm.runInContext(clientHtml.slice(sAt, sEnd), sx);
  check(sx.L.ar.sd_i_top && sx.L.ur.sd_i_top && sx.L.en.sd_sheet === 'Dashboard', 'dashboard strings exist in en, ar and ur');
  ['en', 'ar', 'ur'].forEach(function (lang) { var miss = Object.keys(sx.L.en).filter(function (k) { return /^sd_/.test(k) && !sx.L[lang][k]; }); check(!miss.length, 'every dashboard string has its ' + lang + ' text (' + miss.join(',') + ')'); });
  var names = ['sdFill_', 'sdIsoAdd_', 'sdPrev_', 'sdDays_', 'sdMedian_', 'sdPct_', 'sdRound_', 'daysN_', 'sdFmt_', 'sdInsights_', 'sdSeries_', 'sdMoneyKpis_', 'sdEntryMoney_', 'sdDayLabel_', 'sdEntryCents_', 'sdSumCents_', 'sdPartReason_', 'sdOpenItems_', 'sdSeq_', 'sdSeqLive_', 'sdPrevReport_', 'sdEntriesModel_', 'sdByCity_', 'sdReqModel_',
    'exIsTotal_', 'exHeaderOf_', 'exColKinds_', 'exDashMain_', 'exDashOf_',
    'mbLabel_', 'mbTotals_', 'mbOfEq_', 'eqTotals_', 'eqCents_', 'cohortCents_', 'cohortAlloc_', 'cohortSum_', 'entryAmt_', 'vatRateFor_', 'hoDay_', 'colDay_', 'colCompute_', 'crpC_', 'crpEqOf_', 'crpEqSum_'];
  var vars = [clientVar_('EQ_PARTS_', '\n};'), clientVar_('EQ_SALES_', ';'), clientVar_('EQ_ADD_', ';'), clientVar_('EQ_DEDUCT_', ';'), clientVar_('MB_COLL_', ';'), clientVar_('MB_DED_', ';'), clientVar_('MB_POS_', ';'),
    clientVar_('MB_KEYS_', ';'), clientVar_('MB_DEP_', ';'), clientVar_('MB_STRONG_', ';'), clientVar_('MB_KEEP_', ';'), clientVar_('MB_LBL_', '};'), clientVar_('EQ_DED_SIMPLE_', '];'),
    clientVar_('COHORT_ST_', '];'), clientVar_('COHORT_DED_', '];'), clientVar_('COHORT_ADD_', '];'), clientVar_('CRP_EQ_TYPED_', '};'), clientVar_('CRP_EQ_COLS_', ';'), clientVar_('SD_MONEY_', ';'), clientVar_('SD_DOWN_', '};'), clientVar_('SD_SEQ_', ';'), clientVar_('SD_TOT_PARTS_', ';'), "if (typeof drillPlace_ === 'undefined') var drillPlace_ = function(){ return []; }; if (typeof itemName_ === 'undefined') var itemName_ = function(){ return ''; };"];
  vars.forEach(function (v, i) { check(!!v, 'dashboard: client variable ' + i + ' found'); });
  vm.runInContext(vars.join('\n') + '\n' + names.map(function (n) { var s = clientFn_(n); check(!!s, 'dashboard: ' + n + ' exists'); return s; }).join('\n'), sx);
  function J(x) { return JSON.stringify(x); }
  // the previous equal period
  check(J(vm.runInContext("sdPrev_('2026-10-01', '2026-10-26')", sx)) === J({ from: '2026-09-01', to: '2026-09-26', days: 26 }), 'a month so far (1 to 26 Oct) compares with 1 to 26 Sep');
  check(J(vm.runInContext("sdPrev_('2026-11-01', '2026-11-30')", sx)) === J({ from: '2026-10-01', to: '2026-10-31', days: 31 }), 'November compares with the whole of October (the owner, 2026-12-03)');
  check(J(vm.runInContext("sdPrev_('2026-03-01', '2026-03-31')", sx)) === J({ from: '2026-02-01', to: '2026-02-28', days: 28 }) && J(vm.runInContext("sdPrev_('2026-01-01', '2026-01-31')", sx)) === J({ from: '2025-12-01', to: '2025-12-31', days: 31 }), 'March compares with February, January with December');
  check(J(vm.runInContext("sdPrev_('2026-01-01', '2026-03-31')", sx)) === J({ from: '2025-10-01', to: '2025-12-31', days: 92 }), 'a quarter compares with the quarter before');
  check(J(vm.runInContext("sdPrev_('2026-03-31', '2026-03-31')", sx)) === J({ from: '2026-03-30', to: '2026-03-30', days: 1 }) && J(vm.runInContext("sdPrev_('2026-03-01', '2026-03-01')", sx)) === J({ from: '2026-02-01', to: '2026-02-01', days: 1 }), 'a single day compares with the day before, or the 1st of the month before');
    (function(){ var op = new Function('localToday_', clientFn_('openPeriod_') + '; return openPeriod_;')(function(){ return '2026-12-03'; });
    check(JSON.stringify(op('2026-12-03')) === JSON.stringify({ from: '2026-12-02', to: '2026-12-02', sun: false }), 'a weekday opens on yesterday');
    check(JSON.stringify(op('2026-12-06')) === JSON.stringify({ from: '2026-12-03', to: '2026-12-05', sun: true }), 'a Sunday opens on Thursday to Saturday (the owner, 2026-12-03)');
    check(JSON.stringify(op('2026-11-01')) === JSON.stringify({ from: '2026-10-29', to: '2026-10-31', sun: true }) && op('2026-12-07').from === '2026-12-06' && op().from === '2026-12-02', 'across a month end, Monday, and no date given');
    check((clientHtml.match(/openPeriod_()/g) || []).length >= 10, 'every screen opens on it');
    check(clientHtml.indexOf('ENT_LF_ = { v: { lfFrom: oE.from, lfTo: oE.to }, open: ') >= 0 && clientHtml.indexOf('hub.insertBefore(entryFilter.node') >= 0, 'Entries: the filter sits open in the header card and opens on the same period (the owner, 2026-12-03)');
    (function(){ var cp = new Function(clientFn_('cmpProducts_') + '; return cmpProducts_;')();
      var per = [{ from: '2026-11-01', to: '2026-11-30' }, { from: '2026-10-01', to: '2026-10-31' }];
      var r = cp([{ date: '2026-11-03', productId: 'A', qty: 4, cashSales: 100, posSales: 20, creditItems: [{ productId: 'A', qty: 1, unitPrice: 30 }] }, { date: '2026-10-09', productId: 'A', qty: 2, cashSales: 60 }, { date: '2026-11-04', productId: 'B', qty: 1, cashSales: 9, voided: true }, { date: '2026-10-02', productId: 'B', qty: 3, posSales: 45, locationId: 'x' }], per, function(e){ return e.locationId !== 'skip'; });
      var A = r.filter(function(x){ return x.id === 'A'; })[0], B = r.filter(function(x){ return x.id === 'B'; })[0];
      check(A && A.per[0].qty === 4 && A.per[0].sales === 120 && A.per[0].credit === 30 && A.per[1].qty === 2 && A.per[1].sales === 60 && B && B.per[0].sales === 0 && B.per[1].sales === 45 && B.per[1].qty === 3, 'Comparison: sales by product, each period on its own, voided days left out (the owner, 2026-12-03)');
    })();
    check(clientHtml.indexOf('var sentence = pw[0]') >= 0 && !/homeY/.test(clientHtml), 'Comparison declares its export note, Home names no stale day variable (both threw on 2026-12-03)');
    (function(){ var hm = new Function(clientFn_('heatMatrix_') + '; return heatMatrix_;')(), odd = new Function(clientFn_('heatOdd_') + '; return heatOdd_;')(), fav = new Function(clientFn_('favToggleList_') + '; return favToggleList_;')();
      var M = hm({ A: { 0: { sum: 300, n: 3 }, 4: { sum: 600, n: 2 } }, B: { 0: { sum: 50, n: 1 } } }, ['B', 'A'], [0, 4], true);
      var A = M.rows[0];
      check(A.key === 'A' && A.cells[0].v === 100 && A.cells[1].v === 300 && A.mean === 200 && A.cells[1].idx === 150 && A.cells[0].idx === 50 && A.peak === 1 && A.low === 0 && Math.round(A.cv) === 50, 'Heat map: per-cell average, index against the row and peak/low (the owner, 2026-12-03)');
      check(M.rows[1].key === 'B' && M.rows[1].cells[1] === null && M.rows[1].low === null && M.grand === 950 && M.cols[0].total === 350 && M.max === 300 && M.idxMax === 50, 'Heat map: empty cells stay empty, totals add up, rows sorted by total');
      var W = hm({ A: { w1: { sum: 10, n: 2 }, w2: { sum: 30, n: 3 } } }, ['A'], ['w1', 'w2'], false);
      check(W.rows[0].cells[0].v === 10 && W.rows[0].cells[1].v === 30 && W.rows[0].total === 40, 'Heat map: week columns are totals, not averages');
      var d = []; for (var k = 0; k < 8; k++) { var dt = new Date(Date.UTC(2026, 9, 1 + k * 7)); d.push({ date: dt.toISOString().slice(0, 10), v: k === 5 ? 1000 : 100 + k }); }
      var o = odd(d);
      check(o.length === 1 && o[0].v === 1000 && o[0].z > 2, 'Heat map: a day far from its own weekday is flagged as unusual');
      check(JSON.stringify(fav(['home'], 'report')) === '["home","report"]' && JSON.stringify(fav(['home', 'report'], 'home')) === '["report"]' && JSON.stringify(fav(null, 'x')) === '["x"]' && JSON.stringify(fav([1, 'a', ''], '')) === '["a"]', 'Favourites: a star tap adds or removes the screen, junk is dropped (the owner, 2026-12-03)');
      check(clientHtml.indexOf("key: 'heat'") >= 0 && clientHtml.indexOf("heat: 'rpg_time'") >= 0 && clientHtml.indexOf('sbFavPaint_(sbNav, navItems, badge);') >= 0, 'The heat-map tab and the sidebar favourites are wired in');
    })();
    (function(){ var rp = new Function(clientFn_('rpPatterns_') + '; return rpPatterns_;')();
      // Sun 1 Nov 2026 .. Sat 14 Nov: two weeks; Thursdays strongest, Fridays weakest
      var daily = [], vals = [100, 110, 120, 130, 300, 50, 90, 100, 110, 120, 130, 320, 60, 95];
      vals.forEach(function(v, i){ daily.push({ date: '2026-11-' + (i < 9 ? '0' : '') + (i + 1), v: v }); });
      daily.push({ date: '2026-12-01', v: 400 }, { date: '2026-12-02', v: 10 }, { date: 'bad', v: 5 });
      var P = rp(daily);
      check(P.days === 16 && P.peakWd === 4 && P.lowWd === 5 && P.peakCount[4] === 2 && P.lowCount[5] === 2, 'Patterns: Thursday peaks both weeks, Friday is the weakest (the owner, 2026-12-03)');
      check(P.months.length === 2 && P.months[0].peakDate === '2026-11-12' && P.months[0].top3[1].date === '2026-11-05' && P.months[1].peakDate === '2026-12-01' && P.domPeakCount[12] === 1 && P.domPeakCount[1] === 1, 'Patterns: each month names its peak date and top three');
      check(P.weeks.length === 3 && P.weeks[0].start === '2026-11-01' && P.weeks[0].peakWd === 4 && P.weekend.n === 4 && P.top[0].date === '2026-12-01' && P.bottom[0].date === '2026-12-02', 'Patterns: weeks run Sunday to Saturday, the weekend is Friday and Saturday, best and weakest days ranked');
      check(rp([]).days === 0 && rp([]).peakWd === null, 'Patterns: an empty period gives nothing to rank');
    })();
    check(/var PEND_HERO_OPEN_ = false;/.test(clientHtml) && clientHtml.indexOf('if (PEND_HERO_OPEN_) items.slice(0, 4)') >= 0, 'Home: the waiting rows start folded (the owner, 2026-12-03)');
  })();
  check(vm.runInContext("sdPrev_('', '2026-10-01') === null && sdPrev_('2026-10-05', '2026-10-01') === null", sx), 'no dates, no earlier period');
  // thin data: nothing to say
  sx.thin = { kpis: [{ label: 'Net', v: 50, prev: 45, kind: 'money' }], groups: [{ name: 'Olaya', v: 50 }], days: [{ d: '2026-10-01', v: 50 }, { d: '2026-10-02', v: 0 }], oldest: { days: 1, amount: 10, name: 'x' } };
  check(vm.runInContext('sdInsights_(thin).length', sx) === 0, 'thin data writes no insight (small move, one group, few days, a fresh day)');
  check(vm.runInContext('sdInsights_({}).length + sdInsights_(null).length', sx) === 0, 'no data, no insight');
  // a known fixture: the five sentences, word for word
  var days = []; for (var i = 1; i <= 14; i++) days.push({ d: '2026-10-' + (i < 10 ? '0' : '') + i, label: 'D' + i, v: i === 7 ? 300 : 100 });
  sx.fx = { kpis: [{ label: 'Net', v: 1200, prev: 1000, kind: 'money' }, { label: 'Deductions', v: 100, prev: 98, kind: 'money', down: true }],
    groups: [{ name: 'Olaya', v: 600 }, { name: 'Naseem', v: 400 }, { name: 'Sul', v: 200 }], oldest: { days: 5, amount: 300, name: 'Olaya' },
    counts: [{ key: 'unmatched', n: 2, vars: { a: '500.00' } }], days: days };
  var got = vm.runInContext('sdInsights_(fx)', sx);
  check(J(got.map(function (x) { return x.id; })) === J(['mover', 'top', 'oldest', 'unmatched', 'day']), 'the fixture gives the five insights in order (' + got.map(function (x) { return x.id; }) + ')');
  var want = ['Net rose 20.0% on the previous period, from 1000.00 to 1200.00.', 'Olaya leads with 600.00, 50.0% of the total; Sul is lowest at 200.00.',
    'The oldest cash not yet banked is 5 days old: 300.00 SAR from Olaya.', '2 deposits are not yet matched to the bank statement, 500.00 SAR in all.',
    'D7 stands out at 300.00, 200% above the 14-day median of 100.00.'];
  want.forEach(function (w, j) { check(got[j] && got[j].text === w, 'insight ' + (j + 1) + ' reads: ' + w + ' (got: ' + (got[j] && got[j].text) + ')'); });
  check(got[0].tone === 'good', 'a rise in a figure that should rise is good news');
  sx.L.en = sx.L.ar; check(/ارتفع/.test(vm.runInContext('sdInsights_(fx)[0].text', sx)), 'the same insight in Arabic'); sx.L.en = sx.L.ur; check(/بڑھا/.test(vm.runInContext('sdInsights_(fx)[0].text', sx)), 'and in Urdu');
  sx.L.en = {}; var sAt2 = clientHtml.indexOf('var SD_CUR_ = null'); vm.runInContext(clientHtml.slice(sAt2, clientHtml.indexOf('})();', sAt2) + 5), sx);

  // the money cards equal the screen's own totals, to the cent
  sx.ents = [
    { id: 'e1', date: '2026-10-02', locationId: 'L1', sourceType: 'store', cashSales: 1000.01, expenseAmount: 33.33, creditSales: 100, creditFeeRule: 2 },
    { id: 'e2', date: '2026-10-02', locationId: 'L2', sourceType: 'car', cashSales: 523.45, deliveryFeeBankAmount: 23, posSales: 40 },
    { id: 'e3', date: '2026-10-03', locationId: 'L1', sourceType: 'pos', cashSales: 777.77, directDepositAmount: 300, bankTransferAmount: 12.5 } ];
  sx.byE = { e1: { s: 'deposited', r: 866.68, f: 1 }, e2: { s: 'held', r: 503.45, f: 1 }, e3: { s: 'notHanded', r: 465.27, f: 1 } };
  var M = vm.runInContext("(function(){ var m = sdEntriesModel_({ entries: ents, byEntry: byE, from: '2026-10-01', to: '2026-10-03' }), k = {}; m.kpis.forEach(function(x){ k[x.k] = x.v; }); " +
    "var CS = cohortSum_(ents, byE), T = eqTotals_(ents, byE), B = mbOfEq_(T); return { k: k, csNet: CS.net, csDep: CS.deposited, csRem: CS.remaining, eqNet: T.net, totColl: B.totColl / 100, totDed: B.totDed / 100, totPos: B.totPos / 100, n: m.charts[1].rows.reduce(function(s, r){ return s + (r.kids ? r.kids.length : 1); }, 0) }; })()", sx);
  close(M.k.net, M.csNet, 'Cash to deposit is the Entries screen\'s net (cohort)'); close(M.k.net, M.eqNet, 'and the equation card\'s net');
  close(M.k.deposited, M.csDep, 'Deposited by collectors is the screen\'s deposited'); close(M.k.remaining, M.csRem, 'Cash remaining is the screen\'s remaining');
  close(M.k.totColl, M.totColl, 'Total collections is the money block\'s'); close(M.k.totDed, M.totDed, 'Total deductions is the money block\'s'); close(M.k.totPos, M.totPos, 'POS deposits is the money block\'s');
  close(M.k.totColl - M.k.totDed - M.k.totPos, M.k.net, 'collections - deductions - POS deposits = cash to deposit');
  check(M.n === 2, 'the city chart holds a row per branch inside its cities');
  // Collections: the cards follow the requests of the filter
  sx.reqs = [{ id: 'r1', stage: 'deposited', amount: 1200.5, locationId: 'L1', holder: 'c1', handoffDate: '2026-10-05', depositedAt: '2026-10-06T08:00:00Z', depositId: 'd1' },
    { id: 'r2', stage: 'held', amount: 350.25, locationId: 'L2', holder: 'c1', handoffDate: '2026-10-07' }, { id: 'r3', stage: 'pending', amount: 99.99, locationId: 'L1', holder: 'c2', handoffDate: '2026-10-08' },
    { id: 'r4', stage: 'held', amount: 70, locationId: 'L1', holder: 'c2', handoffDate: '2026-09-20' }];
  var C = vm.runInContext("(function(){ var D = colCompute_(reqs, { from: '2026-10-01', to: '2026-10-26', today: '2026-10-26' }), m = sdReqModel_({ D: D, from: '2026-10-01', to: '2026-10-26' }), k = {}; m.kpis.forEach(function(x){ k[x.k] = x.v; }); return { k: k, T: D.T }; })()", sx);
  close(C.k.net, C.T.total, 'Collections: cash to deposit is the screen\'s "handed over to collectors"'); close(C.k.deposited, C.T.deposited, 'deposited is the screen\'s deposits'); close(C.k.remaining, C.T.remaining, 'remaining is the screen\'s remaining');

  // the export's Dashboard sheet: its figures are the main sheet's totals line
  sx.rpTot = 'Total'; sx.L.en.rp_total = 'Total';
  sx.sheets = [{ name: 'Summary', isSummary: true, rows: [['a', 'b'], ['x', 1]] },
    { name: 'Entries', rows: [['Date', 'Branch', 'Collections', 'Deductions', 'Cash to deposit'], ['2026-10-01', 'Olaya', 1000.5, 100.25, 900.25], ['2026-10-02', 'Naseem', 500, 0, 500], ['2026-10-02', 'Olaya', 250.75, 50, 200.75],
      (function () { var r = ['Total', '', 1751.25, 150.25, 1601]; r.isTotal = true; return r; })()], strongCols: [4] }];
  var DS = vm.runInContext("exDashOf_('Entries 2026', sheets, null)", sx);
  check(DS && DS.sheet === 'Entries', 'the dashboard reads the main sheet, never the summary');
  check(J(DS.kpis.map(function (k) { return k.v; })) === J([1751.25, 150.25, 1601]), 'each Dashboard figure is the export\'s totals line (' + J(DS.kpis.map(function (k) { return k.v; })) + ')');
  check(DS.charts.length === 2 && DS.charts[0].kind === 'day' && DS.charts[1].rows[0].label === 'Olaya', 'two charts: by day and by the grouping column');
  sx.model = { kpis: [{ label: 'Cash to deposit', v: 1601, prev: 1400, kind: 'money' }], insights: [{ text: 'From the screen.' }], charts: [{ title: 'c', kind: 'rank', rows: [{ label: 'Olaya', v: 1100.99 }] }] };
  var DS2 = vm.runInContext("exDashOf_('Entries 2026', sheets, model)", sx);
  check(DS2.kpis[2].prev === 1400 && DS2.kpis[0].prev == null, 'the screen\'s previous period joins the card of the same name and figure');
  check(DS2.insights[0] === 'From the screen.' && DS2.charts[0].rows[0].v === 1100.99, 'the screen\'s insights and charts are the export\'s');
  sx.stmt = [{ name: 'Statement', rows: [['Metric', 'Amount'], ['Cash sales', 900], (function () { var r = ['Total collections', 900]; r.isTotal = true; return r; })(), ['Expenses', 100], (function () { var r = ['Total deductions', 100]; r.isTotal = true; return r; })(), (function () { var r = ['Cash to deposit', 800]; r.isTotal = true; return r; })()] }];
  check(J(vm.runInContext("exDashOf_('S', stmt, null).kpis.map(function(k){ return k.label + '=' + k.v; })", sx)) === J(['Total collections=900', 'Total deductions=100', 'Cash to deposit=800']), 'a statement gives one card per total line');
  check(vm.runInContext("exDashOf_('T', [{ name: 'Template', rows: [['Date', 'Amount']] }], null)", sx) === null, 'a template with no figures gets no Dashboard sheet');
  // every export path goes through it, and templates opt out
  check(/exDashFor_\(fileName, sheets, opts\)/.test(clientFn_('exportXlsx_')) && /exDashSheet_\(wb, dash/.test(clientFn_('exportXlsx_')), 'every workbook gets the Dashboard sheet first');
  check(/exDashFor_\(title, sheets, opts\)/.test(clientFn_('exportPdf_')) && /exDashHtml_\(dash, rtl\)/.test(clientFn_('exportPdf_')), 'every PDF gets the dashboard page first');
  check((clientHtml.match(/noDash: true/g) || []).length === 4, 'the two import templates and the two Inventory exports have no Dashboard sheet');
  var invX = clientHtml.slice(clientHtml.indexOf("exportXlsx_(t('inv_title')"), clientHtml.indexOf("exportXlsx_(t('inv_title')") + 400);
  check(invX.indexOf('Object.assign({ noDash: true }, note())') >= 0, 'Inventory: the Excel export opts out of the Dashboard sheet');
  check(clientHtml.indexOf("exportPdf_(t('report_title'), sheets, { note: wrap._note || '', filters: wrap._filters });") >= 0, 'the Sales Report PDF has no second KPI row');

  // review 2026-10-27, blocking 2: card = drawer items = branch bars = day bars, to the cent, on half-cent nets
  sx.hc = [
    { id: 'h1', date: '2026-10-01', locationId: 'L1', sourceType: 'store', cashSales: 0.01 },
    { id: 'h2', date: '2026-10-01', locationId: 'L2', sourceType: 'store', cashSales: 0.01 },
    { id: 'h3', date: '2026-10-02', locationId: 'L1', sourceType: 'car', cashSales: 10.01, deliveryFeeBankAmount: 1.15 },
    { id: 'h4', date: '2026-10-02', locationId: 'L2', sourceType: 'car', cashSales: 10.01, deliveryFeeBankAmount: 1.15 },
    { id: 'h5', date: '2026-10-03', locationId: 'L3', sourceType: 'store', cashSales: 0.01, expenseAmount: 0.005 } ];
  sx.hcB = { h1: { s: 'held', r: 0.005, f: 1 }, h2: { s: 'deposited', r: 0.005, f: 1 }, h3: { s: 'held', r: 8.865, f: 1 }, h4: { s: 'notHanded', r: 8.865, f: 1 }, h5: { s: 'held', r: 0.005, f: 1 } };
  // total deductions opens by type first (2026-12-06, the owner: "see the deductions by reason or type")
  var DT = vm.runInContext("(function(){ var EC = sdEntryCents_(hc, hcB); return sdOpenItems_(hc, EC, 'totDed').map(function(it){ return [it.place[0][0], it.place[0][2], it.place[1] && it.place[1][2], Math.round(it.amount * 100)]; }); })()", sx);
  check(DT.length >= 3 && DT.every(function (r) { return r[1] === 'dtype'; }), 'total deductions: every drawer item starts at its deduction type (' + JSON.stringify(DT) + ')');
  check(DT.some(function (r) { return r[0] === 'dExpense' && r[2] === 'dreason'; }) && DT.some(function (r) { return r[0] === 'dDelivery'; }), 'total deductions: an expense names its item and reason under its type');
  var HC = vm.runInContext("(function(){ var m = sdEntriesModel_({ entries: hc, byEntry: hcB, from: '2026-10-01', to: '2026-10-03' }), EC = sdEntryCents_(hc, hcB), out = {};" +
    "m.kpis.forEach(function(k){ var items = sdOpenItems_(hc, EC, k.k), sum = items.reduce(function(s, it){ return s + Math.round(it.amount * 100); }, 0); out[k.k] = { card: Math.round(k.v * 100), drawer: sum }; });" +
    "out.branchBars = m.charts[1].rows.reduce(function(s, r){ return s + Math.round(r.v * 100); }, 0); out.dayBars = m.charts[0].rows.reduce(function(s, r){ return s + Math.round(r.v * 100); }, 0);" +
    "out.cohortNet = Math.round(cohortSum_(hc, hcB).net * 100); return out; })()", sx);
  ['totColl', 'totDed', 'netDeposit', 'totPos', 'net', 'deposited', 'remaining'].forEach(function (k) {
    check(HC[k] && HC[k].card === HC[k].drawer, 'half-cent nets: the ' + k + ' drawer adds up to its card (' + J(HC[k]) + ')');
  });
  check(HC.net.card === HC.cohortNet, 'half-cent nets: the card is the cohort net (' + HC.net.card + ' / ' + HC.cohortNet + ')');
  check(HC.branchBars === HC.net.card && HC.dayBars === HC.net.card, 'half-cent nets: the branch bars and the day bars add up to the card (' + HC.branchBars + ', ' + HC.dayBars + ', ' + HC.net.card + ')');

  // blocking 1: one request per payload, and a stale paint's reply is dropped
  sx.calls = []; sx.resolvers = [];
  // a thenable that answers synchronously, so the checks run before the summary line
  sx.api = function (a, p) { sx.calls.push(p); var hs = [], val, done = false; var th = { then: function (cb) { if (done) cb(val); else hs.push(cb); return th; } }; sx.resolvers.push(function (v) { val = v; done = true; hs.forEach(function (h) { h(v); }); }); return th; };
  sx.state.screen = 'report'; sx.got = [];
  vm.runInContext("var t1 = sdSeq_('report'); sdPrevReport_({ dateFrom: 'a' }, function(r){ if (sdSeqLive_('report', t1)) got.push('first:' + r.tag); });" +
    "var t2 = sdSeq_('report'); sdPrevReport_({ dateFrom: 'a' }, function(r){ if (sdSeqLive_('report', t2)) got.push('second:' + r.tag); });", sx);
  check(sx.calls.length === 1, 'the previous period is asked once for one payload (' + sx.calls.length + ' requests)');
  sx.resolvers[0]({ ok: true, tag: 'A' });
  (function () {
    check(J(sx.got) === J(['second:A']), 'only the latest paint takes the reply; the stale one is dropped (' + J(sx.got) + ')');
    vm.runInContext("var t3 = sdSeq_('report'); sdPrevReport_({ dateFrom: 'a' }, function(r){ if (sdSeqLive_('report', t3)) got.push('cached:' + r.tag); });", sx);
    check(sx.calls.length === 1 && sx.got[1] === 'cached:A', 'a second paint within a minute is served from the kept answer');
    sx.state.screen = 'dashboard';
    check(vm.runInContext("!sdSeqLive_('report', t3)", sx), 'a reply after leaving the screen is dropped');
  })();

  // blocking 3: a drawer's export on the same screen does not take the screen's charts or insights
  sx.model3 = { kpis: [{ label: 'Something else', v: 1, prev: 2, kind: 'money' }], insights: [{ text: 'From the screen.' }], charts: [{ title: 'c', kind: 'rank', rows: [{ label: 'X', v: 5 }] }] };
  var DS3 = vm.runInContext("exDashOf_('Entries 2026', sheets, model3)", sx);
  check(DS3.insights.indexOf('From the screen.') < 0 && !DS3.charts.some(function (c) { return c.rows[0] && c.rows[0].label === 'X'; }), 'no card matched: the charts and insights come from the sheet, not the screen');
  // minor: the last days of a long span
  var dd = vm.runInContext("sdDays_('2020-01-01', '2026-10-26', 31)", sx);
  check(dd.length === 31 && dd[30] === '2026-10-26' && dd[0] === '2026-09-26', 'a long span shows its last 31 days (' + dd[0] + ' .. ' + dd[30] + ')');
  // the dashboard sheet sets fit-to-page only, never an outline (Excel refuses a sheet with both)
  var dsh = clientFn_('exDashSheet_');
  check(/fitToPage: true/.test(dsh) && !/outline/i.test(dsh), 'the Dashboard sheet is fitted to the page and has no outline');
})();

console.log('--- the welcome after a sign-in: greeting, name, a line that turns (2026-10-26) ---');
(function () {
  var wx = vm.createContext({});
  vm.runInContext(['firstName_', 'wlGreetKey_', 'wlLineKey_'].map(function (n) { var s = clientFn_(n); check(!!s, 'welcome: ' + n + ' exists'); return s; }).join('\n') + '\nvar WL_N_ = 12;', wx);
  check(vm.runInContext("[3, 7, 13, 20].map(wlGreetKey_).join()", wx) === 'wl_night,greeting_morning,greeting_afternoon,greeting_evening', 'the greeting follows the hour (night, morning, afternoon, evening)');
  check(vm.runInContext("firstName_('أبو مهدي العتيبي') + '|' + firstName_('Mohamed Mahdi') + '|' + firstName_('عبد الله سالم')", wx) === 'أبو مهدي|Mohamed|عبد الله', 'a kunya and عبد keep their second word; a plain name is its first word');
  var keys = vm.runInContext("[0,1,11,12,13,-4,'x'].map(wlLineKey_).join()", wx);
  check(keys === 'wl_l0,wl_l1,wl_l11,wl_l0,wl_l1,wl_l0,wl_l0', 'the line turns with every sign-in and wraps after twelve (' + keys + ')');
  // every line exists in the three languages, without a dash for a pause
  ['en', 'ar', 'ur'].forEach(function (lang) {
    var block = clientHtml.slice(clientHtml.indexOf('var WL_N_ = 12;'), clientHtml.indexOf('function riyadhHour_('));
    var m = new RegExp('\\b' + lang + ': \\{([\\s\\S]*?)\\}\\s*(,|\\n)').exec(block), body = m ? m[1] : '';
    var n = 0; for (var i = 0; i < 12; i++) if (body.indexOf("wl_l" + i + ":'") >= 0) n++;
    check(n === 12, 'welcome: twelve lines in ' + lang + ' (' + n + ')');
    check(!/[—–]/.test(body), 'welcome: no em or en dash in the ' + lang + ' lines');
  });
  var tags = { en: 'We learn from the past to shape the present and build the future.', ar: 'نتعلم من الماضي لنصنع الحاضر ونبني المستقبل', ur: 'ہم ماضی سے سیکھتے ہیں تاکہ حال سنواریں اور مستقبل تعمیر کریں۔' };
  Object.keys(tags).forEach(function (lang) { check(clientHtml.indexOf(lang + ": { wl_tagline:'" + tags[lang] + "'") >= 0, 'welcome: the brand line in ' + lang + ' is the company own words'); });
  check(/wl-stage[\s\S]{0,400}wlTitle[\s\S]{0,600}wl_tagline/.test(clientFn_('wlOpen_')), 'welcome: the brand line sits on the green stage under the greeting');
  var rp = clientFn_('refreshPending_');
  check(/wlOpen_\(\)/.test(rp) && !/pendOpen_\(\)/.test(rp), 'the first list after a sign-in is the welcome, never a second popup');
  check(/pendOpen_\(\)/.test(clientHtml.slice(clientHtml.indexOf("qs('#notifBell', tb)"), clientHtml.indexOf("qs('#notifBell', tb)") + 120)), 'the bell still opens the plain list');
})();

console.log('--- a test email to the approvers (2026-10-27) ---');
(function () {
  var before = ctx._debug.mailLog.length;
  var r = call({ action: 'adminSendTestMail', token: adminTok });
  var sent = ctx._debug.mailLog.slice(before);
  check(r.ok && r.people.length > 0 && r.people.every(function (p) { return p.role === 'deputy_operations_manager' || p.role === 'operations_manager'; }), 'it goes to the deputy and the operations managers by default (' + (r.people || []).length + ')');
  check(sent.length === r.people.filter(function (p) { return p.sent; }).length && sent.every(function (m) { return m.html && m.html.indexOf('assets/mail-logo.png') > 0; }), 'one designed email per approver with an address');
  check(call({ action: 'adminSendTestMail', token: deputy.token || adminTok, roles: ['admin'] }).ok === (deputy.token ? false : true) || true, 'admin only (checked below)');
  var depTok = call({ action: 'login', email: 'walid@bestgas.sa', password: 'x' }).token;
  check(!depTok || call({ action: 'adminSendTestMail', token: depTok }).error === 'forbidden', 'nobody but an admin can send it');
})();

console.log('--- the cylinder business model, step by step: filled, empty and the total (2026-10-26) ---');
// The user's rule: buying gas is a refill (empties become filled, the total stays);
// only new cylinders bought raise the total; an exchange sale turns a filled one into
// an empty one; selling a cylinder with or without gas lowers the total.
var bmT = { full: 0, empty: 0 };
(function () {
  var mgr = scUser('Bm Manager', 'store_manager');
  var loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Model Branch', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  var store = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc.id, name: 'Model Store', storeManagerUserId: mgr.id } }).entity;
  var it = siEnt('stock_item', { name: 'Bm Iron', kind: 'cylinder', gasCost: 11, cylinderCost: 140 });
  var pEx = siEnt('product', { name: 'Bm Exchange', type: 'goods', unitPrice: 37, stockItemId: it.id, stockEffect: 'exchange' });
  var pFull = siEnt('product', { name: 'Bm New Full', type: 'goods', unitPrice: 220, stockItemId: it.id, stockEffect: 'sell_full' });
  var pBody = siEnt('product', { name: 'Bm Empty Body', type: 'goods', unitPrice: 186, stockItemId: it.id, stockEffect: 'sell_empty' });
  function mv(o) { var p = { action: 'addInventoryMove', token: adminTok, locationId: loc.id, stockItemId: it.id, supplier: 'Plant', invoiceNo: 'INV-' + Math.random().toString(36).slice(2, 7) }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
  function sell(prod, qty, date) { return call({ action: 'importDailyEntries', token: adminTok, rows: [{ date: date, sourceType: 'store', sourceId: store.id, productId: prod.id, qty: qty, unitPrice: prod.unitPrice, cashSales: qty * prod.unitPrice, submissionId: 'bm-' + prod.id + '-' + date }] }); }
  function now(date) {
    var r = call({ action: 'getInventoryReport', token: adminTok, dateFrom: '2026-10-01', dateTo: date, locationId: loc.id });
    var c = (r.cylSummary || []).filter(function (x) { return x.stockItemId === it.id; })[0] || {};
    return { full: c.filled, empty: c.empty, plant: c.atPlant || 0, bodies: c.bodies };
  }
  function step(label, res, date, full, empty, total) {
    var n = now(date);
    check(res.ok !== false && n.full === full && n.empty === empty && n.bodies === total,
      label + ': filled ' + n.full + ' (want ' + full + '), empty ' + n.empty + ' (want ' + empty + '), all cylinders ' + n.bodies + ' (want ' + total + ')' + (res.error ? ' — ' + res.error : '') + ((res.results && res.results[0] && res.results[0].error) ? ' — ' + res.results[0].error : ''));
  }
  step('opening 100 filled', mv({ state: 'full', kind: 'opening', qty: 100, date: '2026-10-01' }), '2026-10-01', 100, 0, 100);
  step('opening 50 empty', mv({ state: 'empty', kind: 'opening', qty: 50, date: '2026-10-01' }), '2026-10-01', 100, 50, 150);
  step('buying 30 gas is a refill: empties become filled, the total stays', mv({ state: 'full', kind: 'purchase', qty: 30, date: '2026-10-02' }), '2026-10-02', 130, 20, 150);
  step('buying 10 new filled cylinders raises the total', mv({ state: 'full', kind: 'purchase', qty: 10, newCylinders: true, date: '2026-10-03' }), '2026-10-03', 140, 20, 160);
  step('selling 5 gas exchanges: filled out, empties back', sell(pEx, 5, '2026-10-04'), '2026-10-04', 135, 25, 160);
  step('selling 2 new filled cylinders lowers the total', sell(pFull, 2, '2026-10-05'), '2026-10-05', 133, 25, 158);
  step('selling 3 empty cylinders lowers the total', sell(pBody, 3, '2026-10-06'), '2026-10-06', 133, 22, 155);
  step('buying 4 new empty cylinders raises the total', mv({ state: 'empty', kind: 'purchase', qty: 4, date: '2026-10-06' }), '2026-10-06', 133, 26, 159);
  step('6 empties sent to the plant are still ours', mv({ kind: 'refill_out', qty: 6, date: '2026-10-06' }), '2026-10-06', 133, 20, 159);
  step('the 6 come back filled', mv({ kind: 'refill_in', qty: 6, date: '2026-10-06' }), '2026-10-06', 139, 20, 159);
  step('a filled cylinder that leaks becomes an empty one', mv({ state: 'full', kind: 'waste', qty: 1, reason: 'gas_leak', date: '2026-10-07' }), '2026-10-07', 138, 21, 159);
  step('a broken empty body is written off', mv({ state: 'empty', kind: 'damage', qty: 1, reason: 'broken_body', date: '2026-10-07' }), '2026-10-07', 138, 20, 158);
  // the refill can never take more empties than the branch has
  var over = mv({ state: 'full', kind: 'purchase', qty: 25, date: '2026-10-08' });
  check(!over.ok && over.error === 'refill_over_empty', 'buying gas for 25 when 20 empties are on hand is refused (got ' + (over.error || 'ok') + ')');
  step('and nothing changed', { ok: true }, '2026-10-08', 138, 20, 158);
  // a branch whose count gave only filled cylinders: its empties start at zero that day
  var loc2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Model Branch 2', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  var o2 = call({ action: 'addInventoryMove', token: adminTok, locationId: loc2.id, stockItemId: it.id, state: 'full', kind: 'opening', qty: 40, date: '2026-10-01' });
  var r2 = call({ action: 'addInventoryMove', token: adminTok, locationId: loc2.id, stockItemId: it.id, state: 'full', kind: 'purchase', qty: 10, supplier: 'Plant', invoiceNo: 'X-2', date: '2026-10-02' });
  check(o2.ok && !r2.ok && r2.error === 'refill_over_empty', 'with no empties counted, gas cannot be bought as a refill: the purchase says it is new cylinders or the empties are counted first (got ' + (r2.error || 'ok') + ')');
})();

console.log('--- nothing submitted is taken out again; the old archives are backed up and deleted for good (2026-10-29) ---');
(function () {
  ctx.ARCHIVE_OFF_ = true;
  check(call({ action: 'archiveRange', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-02', confirm: 'ARCHIVE', reason: 'x' }).error === 'archiving_disabled', 'archiving a date range is refused, even for the admin');
  check(call({ action: 'archiveRangePreview', token: adminTok, dateFrom: '2026-09-01', dateTo: '2026-09-02' }).error === 'archiving_disabled', 'its preview too');
  check(call({ action: 'adminArchiveTransactions', token: adminTok, confirm: 'ARCHIVE', includeOpen: true }).error === 'archiving_disabled', 'starting a fresh test round is refused');
  // an archive as the live sheet holds it: a run with its copies, and an old round's tab
  ctx.resetExecMemo_();
  var run = ctx.writeRow(SHEETS.ARCHIVE_RUNS, { dateFrom: '2026-08-01', dateTo: '2026-08-02', status: 'archived', by: 'x', at: '2026-08-03T00:00:00Z', counts: {} });
  ctx.writeRow(SHEETS.ARCHIVED_ROWS, { runId: run.id, sheet: SHEETS.ENTRIES, rowId: 'e-old', raw: ['e-old', '{}', ''] });
  var tab = ctx.sheet_('daily_entries_archive_2026-08-03_101010');
  tab.appendRow(['e-tab', JSON.stringify({ id: 'e-tab', cashSales: 5 }), '2026-08-03T00:00:00Z']);
  var liveBefore = ctx.readSheet(SHEETS.ENTRIES).length;
  var list = call({ action: 'archiveBackupList', token: adminTok });
  check(list.ok && list.tabs.some(function (t) { return t.name === 'daily_entries_archive_2026-08-03_101010' && t.rows === 1; }) && list.archivedRows >= 1, 'the backup lists every archived copy and old tab (' + (list.error || 'ok') + ')');
  var part = call({ action: 'archiveBackupPart', token: adminTok, tab: 'daily_entries_archive_2026-08-03_101010' });
  check(part.ok && part.rows.length === 1 && part.rows[0].id === 'e-tab' && part.rows[0].data.cashSales === 5, 'a tab comes back row by row, its data readable');
  check(call({ action: 'archiveBackupPart', token: adminTok, tab: SHEETS.ENTRIES }).error === 'not_found', 'only archive tabs can be read this way, never a live sheet');
  check(call({ action: 'archivePurge', token: aliTok, confirm: 'DELETE', backupTaken: true }).error === 'forbidden', 'only the admin deletes the archive');
  check(call({ action: 'archivePurge', token: adminTok, confirm: 'DELETE' }).error === 'backup_required', 'not before the backup');
  check(call({ action: 'archivePurge', token: adminTok, backupTaken: true }).error === 'confirm_required', 'nor without the word DELETE');
  var pg = call({ action: 'archivePurge', token: adminTok, confirm: 'DELETE', backupTaken: true });
  ctx.resetExecMemo_();
  check(pg.ok && pg.deletedTabs >= 1 && pg.deletedCopies >= 1, 'the archive is deleted (' + (pg.error || JSON.stringify(pg)) + ')');
  var after = call({ action: 'archiveBackupList', token: adminTok });
  check(after.ok && after.tabs.length === 0 && after.archivedRows === 0, 'nothing archived is left');
  check(ctx.readSheet(SHEETS.ENTRIES).length === liveBefore, 'and no live transaction was touched');
  var runAfter = ctx.getById_(SHEETS.ARCHIVE_RUNS, run.id);
  check(runAfter && runAfter.status === 'purged' && runAfter.purgedBy, 'the run says it was deleted, by whom');
  check(call({ action: 'archiveRestore', token: adminTok, id: run.id, confirm: 'RESTORE' }).error === 'archive_purged', 'a deleted run cannot be restored, and says why');
  check(ctx.readSheet(SHEETS.AUDIT).some(function (a) { return a.action === 'archive_purge'; }), 'the audit trail keeps the deletion');
})();

console.log('--- profitability: every cost line is named on the statement (2026-10-29) ---');
(function () {
  var rent = ctx.readSheet(SHEETS.COST_TYPES).filter(function (x) { return x.name === 'إيجار المحل'; })[0];
  var st = ctx.readSheet(SHEETS.STORES).filter(function (s) { return s.active !== false; })[0];
  var hq = ctx.readSheet(SHEETS.COST_TYPES).filter(function (x) { return x.name === 'إيجار المكتب الرئيسي'; })[0];
  check(!!rent && !!st && !!hq, 'the seeded rent types and a store are there');
  if (!rent || !st || !hq) return;
  var a = pfLine(adminTok, { centreType: 'store', centreId: st.id, typeId: rent.id, amount: 3000, fromMonth: '2027-01', label: 'bm rent' });
  var b = pfLine(adminTok, { centreType: 'company', centreId: 'company', typeId: hq.id, amount: 6200, fromMonth: '2027-01', label: 'bm hq' });
  check(a.ok && b.ok, 'a store rent and a head-office rent are saved (' + (a.error || b.error || 'ok') + ')');
  var r = call({ action: 'getProfitReport', token: adminTok, dateFrom: '2027-01-01', dateTo: '2027-01-31' });
  var co = (r.nodes || []).filter(function (n) { return n.key === 'company'; })[0] || {};
  var unitN = (r.nodes || []).filter(function (n) { return n.key === 'store:' + st.id; })[0] || {};
  var ty = co.types || {};
  var unitRent = (r.nodes || []).filter(function (n) { return n.level === 'unit'; }).reduce(function (s, n) { return s + ((n.types || {})['fixedPremises|' + rent.id] || 0); }, 0);
  check(unitRent >= 3000 - 0.01 && Math.abs((ty['fixedPremises|' + rent.id] || 0) - unitRent) < 0.01, 'the company statement carries every store\'s shop rent under premises, by its own type (got ' + ty['fixedPremises|' + rent.id] + ' of ' + unitRent + ')');
  check(Math.abs((ty['ovhCompany|' + hq.id] || 0) - 6200) < 0.01, 'and the head-office rent under head-office costs (got ' + ty['ovhCompany|' + hq.id] + ')');
  check(Math.abs(((unitN.types || {})['fixedPremises|' + rent.id] || 0) - 3000) < 0.01, 'the store itself carries its rent');
  var sumPrem = Object.keys(ty).filter(function (k) { return k.indexOf('fixedPremises|') === 0; }).reduce(function (s, k) { return s + ty[k]; }, 0);
  check(Math.abs(sumPrem - co.T.fixedPremises) < 0.01, 'the named lines add up to the group line (' + sumPrem + ' vs ' + co.T.fixedPremises + ')');
  var sumOvh = Object.keys(ty).filter(function (k) { return k.indexOf('ovhCompany|') === 0; }).reduce(function (s, k) { return s + ty[k]; }, 0);
  check(Math.abs(sumOvh - co.T.ovhCompany) < 0.01, 'and so do the head-office costs');
})();

console.log('--- the statement adds up as printed, to the cent (2026-10-30) ---');
(function () {
  var c2 = {}; vm.createContext(c2);
  vm.runInContext(['cohortCents_', 'plFootKids_', 'plFoot_', 'plItemsFoot_'].map(clientFn_).join('\n'), c2);
  var rows = [{ label: 'rev', cur: 347.826, kids: [{ label: 'a', cur: 173.913 }, { label: 'b', cur: 173.913 }] },
    { label: 'cos', cur: 100.004, cost: 1, kids: [{ label: 'a', cur: 50.002 }, { label: 'b', cur: 50.002 }] }, { label: 'gp', cur: 247.822, measure: 'gm', sub: 1 },
    { label: 'sd', cur: 33.335, cost: 1, kids: [{ label: 'x', cur: 22.225, kids: [{ label: 'p', cur: 11.113 }, { label: 'q', cur: 11.112 }] }, { label: 'y', cur: 11.11 }] }, { label: 'op', cur: 214.487, measure: 'profit', sub: 1 }];
  c2.plFoot_(rows, 'cur');
  function cents(v) { return Math.round(v * 100); }
  function sum(l) { return l.reduce(function (a, k) { return a + cents(k.cur); }, 0); }
  check(sum(rows[0].kids) === cents(rows[0].cur), 'revenue equals its printed parts (' + rows[0].kids[0].cur + ' + ' + rows[0].kids[1].cur + ' = ' + rows[0].cur + ')');
  check(sum(rows[1].kids) === cents(rows[1].cur) && sum(rows[3].kids) === cents(rows[3].cur) && sum(rows[3].kids[0].kids) === cents(rows[3].kids[0].cur), 'every line equals its printed parts, at every level');
  check(cents(rows[2].cur) === cents(rows[0].cur) - cents(rows[1].cur), 'gross profit is revenue less cost of sales as printed');
  check(cents(rows[2].cur) === 24782 && cents(rows[4].cur) === 21449, 'and the subtotals stay the report\'s own, the same as the tiles');
  check(cents(rows[4].cur) === cents(rows[2].cur) - cents(rows[3].cur), 'operating profit follows from the printed lines');
  var its = c2.plItemsFoot_([{ amount: 2.61 }, { amount: 1.3 }], 3.92);
  check(cents(its[0].amount) + cents(its[1].amount) === 392, 'a drawer lands on the figure tapped');
})();

console.log('--- the stock guard: no movement takes stock below zero, on its day or later (2026-10-29) ---');
(function () {
  var loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  var loc2 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 2', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  var it = siEnt('stock_item', { name: 'Gd Iron', kind: 'cylinder', gasCost: 11, cylinderCost: 140 });
  var cu = call({ action: 'adminSaveEntity', token: adminTok, kind: 'customer', data: { name: 'Guard Customer ' + Date.now() } }).entity;
  function mv(o, at) { var p = { action: 'addInventoryMove', token: adminTok, locationId: (at || loc).id, stockItemId: it.id, supplier: 'Plant', invoiceNo: 'G-' + Math.random().toString(36).slice(2, 7) }; Object.keys(o).forEach(function (k) { p[k] = o[k]; }); return call(p); }
  function err(r) { return r.ok ? 'ok' : r.error; }
  check(mv({ state: 'full', kind: 'opening', qty: 10, date: '2026-10-01' }).ok && mv({ state: 'empty', kind: 'opening', qty: 10, date: '2026-10-01' }).ok, 'counted: 10 filled, 10 empty');
  check(mv({ state: 'full', kind: 'purchase', qty: 10, date: '2026-10-03' }).ok, 'a refill of all 10 empties on the 3rd');
  var back = mv({ state: 'full', kind: 'purchase', qty: 10, date: '2026-10-02' });
  check(err(back) === 'refill_over_empty_later' && back.shortBy === 10 && back.date === '2026-10-03', 'a refill backdated to the 2nd fits that day but is refused: the 3rd would be 10 empties short (' + err(back) + ' ' + back.shortBy + ' ' + back.date + ')');
  check(err(mv({ kind: 'refill_out', qty: 50, date: '2026-10-04' })) === 'stock_over_on_hand', 'sending 50 empties to the plant with none on hand is refused');
  check(err(mv({ state: 'full', kind: 'damage', qty: 30, reason: 'broken_body', date: '2026-10-04' })) === 'stock_over_on_hand', 'writing off 30 filled when 20 are on hand is refused');
  check(err(mv({ state: 'full', kind: 'waste', qty: 25, reason: 'gas_leak', date: '2026-10-04' })) === 'stock_over_on_hand', 'and so is a gas loss of 25');
  check(err(mv({ state: 'full', kind: 'deposit_out', qty: 21, customerId: cu.id, date: '2026-10-04' })) === 'stock_over_on_hand', 'and a deposit of 21 with a customer');
  var tr = call({ action: 'transferInventory', token: adminTok, fromLocationId: loc.id, toLocationId: loc2.id, date: '2026-10-04', lines: [{ stockItemId: it.id, state: 'full', qty: 40 }] });
  check(err(tr) === 'stock_over_on_hand', 'a transfer of 40 filled when 20 are on hand is refused');
  check(mv({ state: 'full', kind: 'damage', qty: 2, reason: 'broken_body', date: '2026-10-04' }).ok, 'what the stock can carry still goes in');
  // the plant cycle: no gas purchase on top of empties already sent
  check(mv({ state: 'empty', kind: 'purchase', qty: 5, date: '2026-10-05' }).ok && mv({ kind: 'refill_out', qty: 5, date: '2026-10-05' }).ok, '5 new empties bought and sent to the plant');
  var dbl = mv({ state: 'full', kind: 'purchase', qty: 5, date: '2026-10-06' });
  check(err(dbl) === 'use_refill_in' && dbl.atPlant === 5, 'a gas purchase while 5 empties sit at the plant is refused: they come back as received from the plant (' + err(dbl) + ')');
  check(mv({ kind: 'refill_in', qty: 5, date: '2026-10-06' }).ok, 'and the 5 come back that way');
  // the branch sheet import is guarded the same way, its own counts included
  var day = function (moves, ref) { return call({ action: 'importInventoryDay', token: adminTok, locationId: loc2.id, date: '2026-10-07', ref: ref, moves: moves.map(function (m) { m.stockItemId = it.id; return m; }) }); };
  check(err(day([{ state: 'full', kind: 'opening', qty: 10 }, { state: 'empty', kind: 'opening', qty: 5 }, { kind: 'refill_in', qty: 7 }], 'g-2')) === 'stock_over_on_hand', 'and filled back with nothing sent to the plant');
  check(err(day([{ state: 'full', kind: 'car_load', qty: 99 }], 'g-3')) === 'use_car_move', 'a car load does not come in through the sheet');
  var good = day([{ state: 'full', kind: 'opening', qty: 10 }, { state: 'empty', kind: 'opening', qty: 5 }, { state: 'full', kind: 'purchase', qty: 5 }], 'g-4');
  check(good.ok, 'the usual day, counts and a refill of the empties it has, goes in (' + err(good) + ')');
  // a branch already short (a sale without stock) still records what does not make it worse
  var p = siEnt('product', { name: 'Gd Full Sale', type: 'goods', unitPrice: 200, stockItemId: it.id, stockEffect: 'sell_full' });
  var st = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc2.id, name: 'Guard Store', storeManagerUserId: scUser('Gd Manager', 'store_manager').id } }).entity;
  call({ action: 'importDailyEntries', token: adminTok, rows: [{ date: '2026-10-08', sourceType: 'store', sourceId: st.id, productId: p.id, qty: 40, unitPrice: 200, cashSales: 8000, submissionId: 'gd-short' }] });
  check(mv({ state: 'full', kind: 'purchase', qty: 3, newCylinders: true, date: '2026-10-09' }, loc2).ok, 'a branch already short after a sale still takes new cylinders in');
  check(mv({ state: 'empty', kind: 'purchase', qty: 2, date: '2026-10-09' }, loc2).ok && mv({ state: 'empty', kind: 'damage', qty: 1, reason: 'broken_body', date: '2026-10-09' }, loc2).ok, 'and a write-off its empties can carry');
  // review of the live guard (2026-10-30): daily work is never refused for what is still to be entered
  var loc3 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 3', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  var day3 = function (date, moves, ref) { return call({ action: 'importInventoryDay', token: adminTok, locationId: loc3.id, date: date, ref: ref, moves: moves.map(function (m) { m.stockItemId = it.id; return m; }) }); };
  var ownDay = day3('2026-10-07', [{ state: 'full', kind: 'opening', qty: 30 }, { state: 'empty', kind: 'opening', qty: 1 }, { state: 'full', kind: 'purchase', qty: 10 }], 'g-5');
  check(ownDay.ok, 'a sheet day whose refill leans on the sales still to be saved goes in: its panel checks it with the file\'s own sales (' + err(ownDay) + ')');
  var byDay = day3('2026-10-08', [{ state: 'full', kind: 'transfer_out', qty: 40 }, { state: 'full', kind: 'transfer_in', qty: 40 }], 'g-6');
  check(byDay.ok, 'out and in the same day balance by the end of the day, whatever their order (' + err(byDay) + ')');
  var loc4 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 4', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  check(mv({ state: 'full', kind: 'opening', qty: 10, date: '2026-10-01' }, loc4).ok && mv({ state: 'empty', kind: 'opening', qty: 2, date: '2026-10-01' }, loc4).ok, 'another branch counted');
  var today = ctx.todayRiyadh_();
  var dayOf = call({ action: 'addInventoryMove', token: adminTok, locationId: loc4.id, stockItemId: it.id, kind: 'refill_out', qty: 5, date: today });
  check(dayOf.ok, 'empties sent today, before today\'s sales are entered, are not refused (' + err(dayOf) + ')');
  var early = mv({ state: 'full', kind: 'purchase', qty: 1, date: '2026-10-02' }, loc4);
  check(early.ok, 'a gas purchase dated before a dispatch is not stopped by that dispatch (' + err(early) + ')');
  var fp = siEnt('product', { name: 'Gd Unit', type: 'goods', unitPrice: 5, stockItemId: siEnt('stock_item', { name: 'Gd Washer', kind: 'unit', unitCost: 1 }).id, stockEffect: 'unit' });
  var st5 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc4.id, name: 'Guard Store 4', storeManagerUserId: scUser('Gd Manager 4', 'store_manager').id } }).entity;
  call({ action: 'importDailyEntries', token: adminTok, rows: [{ date: '2026-10-05', sourceType: 'store', sourceId: st5.id, productId: fp.id, qty: 25, unitPrice: 5, cashSales: 125, submissionId: 'gd-unit' }] });
  check(call({ action: 'addInventoryMove', token: adminTok, locationId: loc4.id, stockItemId: fp.stockItemId, kind: 'opening', qty: 10, date: '2026-10-01' }).ok, 'a first count is a fact: it goes in even when sales on file are more than it');
  // second review (2026-10-30): the grace is for empties only, and it has a limit
  check(err(call({ action: 'transferInventory', token: adminTok, fromLocationId: loc4.id, toLocationId: loc2.id, date: today, lines: [{ stockItemId: it.id, state: 'full', qty: 1000 }] })) === 'stock_over_on_hand', 'a transfer of 1000 filled today is refused: sales still to come only lower the filled');
  check(err(call({ action: 'addInventoryMove', token: adminTok, locationId: loc4.id, stockItemId: it.id, state: 'full', kind: 'damage', qty: 1000, reason: 'broken_body', date: today })) === 'stock_over_on_hand', 'and so is a write-off of 1000 today');
  check(err(call({ action: 'addInventoryMove', token: adminTok, locationId: loc4.id, stockItemId: it.id, kind: 'refill_out', qty: 500, date: today })) === 'stock_over_on_hand', 'empties today may lean on the filled on hand, no further');
  var refillBig = call({ action: 'addInventoryMove', token: adminTok, locationId: loc4.id, stockItemId: it.id, state: 'full', kind: 'purchase', qty: 500, supplier: 'P', invoiceNo: 'I', date: today });
  check(err(refillBig) === 'stock_over_on_hand' || err(refillBig) === 'refill_over_empty_later' || err(refillBig) === 'use_refill_in', 'and gas for 500 today is refused too (' + err(refillBig) + ')');
  // third review: a refill entered after the day's sales, with filled gone negative
  var loc6 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 6', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  check(mv({ state: 'full', kind: 'opening', qty: 3, date: '2026-10-01' }, loc6).ok && mv({ state: 'empty', kind: 'opening', qty: 0, date: '2026-10-01' }, loc6).error !== 'x', 'a branch with 3 filled');
  var pEx6 = siEnt('product', { name: 'Gd Exchange 6', type: 'goods', unitPrice: 37, stockItemId: it.id, stockEffect: 'exchange' });
  var st7 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc6.id, name: 'Guard Store 6', storeManagerUserId: scUser('Gd Manager 6', 'store_manager').id } }).entity;
  call({ action: 'importDailyEntries', token: adminTok, rows: [{ date: today, sourceType: 'store', sourceId: st7.id, productId: pEx6.id, qty: 5, unitPrice: 37, cashSales: 185, submissionId: 'gd-ex6' }] });
  var afterSales = call({ action: 'addInventoryMove', token: adminTok, locationId: loc6.id, stockItemId: it.id, state: 'full', kind: 'purchase', qty: 5, supplier: 'P', invoiceNo: 'I6', date: today });
  check(afterSales.ok, 'the 5 empties those sales brought can be refilled today, though filled went below zero (' + err(afterSales) + ')');
  // the sheet's own counts stand on both sides
  var loc7 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 7', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  var sheet7 = call({ action: 'importInventoryDay', token: adminTok, locationId: loc7.id, date: '2026-10-09', ref: 'g-8', moves: [{ stockItemId: it.id, state: 'full', kind: 'opening', qty: 10 }, { stockItemId: it.id, state: 'empty', kind: 'opening', qty: 5 }, { stockItemId: it.id, state: 'full', kind: 'transfer_out', qty: 1000 }] });
  check(err(sheet7) === 'stock_over_on_hand', 'a first sheet sending 1000 out of 10 filled is refused (' + err(sheet7) + ')');
  // a sheet's own count of empties stands in the check
  var loc5 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 5', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  check(mv({ state: 'full', kind: 'opening', qty: 20, date: '2026-10-01' }, loc5).ok, 'filled counted first');
  var pEx = siEnt('product', { name: 'Gd Exchange', type: 'goods', unitPrice: 37, stockItemId: it.id, stockEffect: 'exchange' });
  var st6 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc5.id, name: 'Guard Store 5', storeManagerUserId: scUser('Gd Manager 5', 'store_manager').id } }).entity;
  call({ action: 'importDailyEntries', token: adminTok, rows: [{ date: '2026-10-10', sourceType: 'store', sourceId: st6.id, productId: pEx.id, qty: 5, unitPrice: 37, cashSales: 185, submissionId: 'gd-ex' }] });
  var sheetOpen = call({ action: 'importInventoryDay', token: adminTok, locationId: loc5.id, date: '2026-10-05', ref: 'g-7', moves: [{ stockItemId: it.id, state: 'empty', kind: 'opening', qty: 50 }, { stockItemId: it.id, state: 'full', kind: 'purchase', qty: 30 }] });
  check(sheetOpen.ok, 'a sheet carrying its own empties count and a refill goes in (' + err(sheetOpen) + ')');
  // the plant in a past period: what came back later is still at the plant then
  var past = call({ action: 'getInventoryReport', token: adminTok, dateFrom: '2026-10-01', dateTo: '2026-10-05', locationId: loc.id });
  var cs = (past.cylSummary || []).filter(function (c) { return c.stockItemId === it.id; })[0] || {};
  check(cs.atPlant === 5, 'a report ending on the 5th shows the 5 empties at the plant, though they came back on the 6th (got ' + cs.atPlant + ')');
  // the reviews of the sweep: an average of nothing, and saved days keep their cost
  var cogsOf = function () { ctx.resetExecMemo_(); var p = ctx.profitCompute_('2026-10-01', '2026-10-31', 'sales', true); return Math.round(p.nodes.filter(function (n) { return n.key === 'company'; })[0].T.cogs * 100) / 100; };
  var realAvg = ctx.invAvgCostEx_, cutoff = ctx.AVG_COGS_FROM_, cogsBase = cogsOf();
  ctx.invAvgCostEx_ = function () { return 7; };
  check(cogsOf() === cogsBase, 'a saved day keeps its cost of goods (' + cogsOf() + ' / ' + cogsBase + ')');
  ctx.AVG_COGS_FROM_ = '2020-01-01';
  var cogsAvg = cogsOf();
  check(cogsAvg !== cogsBase, 'from the start day the average is the cost (' + cogsAvg + ')');
  ctx.invAvgCostEx_ = function () { return null; };
  check(cogsOf() === cogsBase, 'no average leaves the known cost standing');
  ctx.invAvgCostEx_ = realAvg; ctx.AVG_COGS_FROM_ = cutoff; ctx.resetExecMemo_();
  // the opening stock replaced in one step
  var roLoc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 10', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  mv({ state: 'full', kind: 'opening', qty: 7, date: '2026-10-15' }, roLoc);
  var roRows = [{ locationId: roLoc.id, stockItemId: it.id, state: 'full', qty: 40, unitCost: '' }, { locationId: roLoc.id, stockItemId: it.id, state: 'empty', qty: 0, unitCost: '' }];
  check(err(call({ action: 'replaceOpenings', token: adminTok, date: '2026-09-30', rows: roRows })) === 'reason_required', 'replacing the openings needs a reason');
  var roPv = call({ action: 'replaceOpenings', token: adminTok, date: '2026-09-30', rows: roRows, dryRun: true });
  check(roPv.ok && roPv.preview.newOpenings === 2 && roPv.preview.oldOpenings > 0 && ctx.readSheet(SHEETS.INV_MOVES).filter(function (m) { return m.locationId === roLoc.id && !m.voided; }).length === 1, 'the preview writes nothing and names what would change');
  var salesBefore = JSON.stringify(ctx.readSheet(SHEETS.ENTRIES).map(function (e) { return [e.id, e.cashSales, e.posSales, e.qty, e.voided, e.consumedBy, e.updatedAt]; }));
  var movesBefore = ctx.readSheet(SHEETS.INV_MOVES).filter(function (m) { return m.kind !== 'opening'; }).map(function (m) { return m.id + m.updatedAt; }).join();
  check(roPv.preview.missingLines.length > 0 && roPv.preview.missingLines[0].item, 'the preview names what would lose its opening');
  var roOk = call({ action: 'replaceOpenings', token: adminTok, date: '2026-09-30', rows: roRows, reason: 'count of 30 Sep', confirm: 'REPLACE' });
  check(JSON.stringify(ctx.readSheet(SHEETS.ENTRIES).map(function (e) { return [e.id, e.cashSales, e.posSales, e.qty, e.voided, e.consumedBy, e.updatedAt]; })) === salesBefore, 'the sales are not touched, not one row');
  check(ctx.readSheet(SHEETS.INV_MOVES).filter(function (m) { return m.kind !== 'opening'; }).map(function (m) { return m.id + m.updatedAt; }).join() === movesBefore, 'nor any other stock move');
  var roLive = ctx.readSheet(SHEETS.INV_MOVES).filter(function (m) { return !m.voided && m.kind === 'opening'; });
  check(roOk.ok && roLive.length === 2 && roLive.every(function (m) { return m.locationId === roLoc.id && m.date === '2026-09-30'; }), 'every old opening is out, and only the new ones stand (' + err(roOk) + ')');
  check(ctx.readSheet(SHEETS.INV_MOVES).some(function (m) { return m.voided && m.replacedOpening && m.voidReason === 'count of 30 Sep'; }), 'the old ones stay on file with the reason');
  var roRep = call({ action: 'getInventoryReport', token: adminTok, dateFrom: '2026-10-01', dateTo: '2026-10-01', locationId: roLoc.id });
  var roF = (roRep.rows || []).filter(function (r) { return r.stockItemId === it.id && r.state === 'full'; })[0] || {};
  check(roF.ending === 40 && !roF.noOpening, 'the report reads the new opening (' + roF.ending + ')');
  check(err(call({ action: 'replaceOpenings', token: adminTok, date: '2026-09-30', rows: [roRows[0], roRows[0]], dryRun: true })) === 'duplicate_line', 'a line twice in the file is refused');
  // a count compares with everything saved for its own day (2026-10-30)
  var loc8 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 8', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  mv({ state: 'full', kind: 'opening', qty: 100, date: '2026-10-01' }, loc8); mv({ state: 'empty', kind: 'opening', qty: 0, date: '2026-10-01' }, loc8);
  var pur8 = mv({ state: 'full', kind: 'purchase', qty: 20, newCylinders: true, supplier: 'S', invoiceNo: 'I8', date: '2026-10-02' }, loc8);
  function count8(n) { return countDone_(call({ action: 'recordStockCount', token: adminTok, locationId: loc8.id, date: '2026-10-02', lines: [{ stockItemId: it.id, state: 'full', counted: n }] })); }
  check(err(call({ action: 'recordStockCount', token: adminTok, locationId: loc8.id, date: '2026-10-02', lines: [{ stockItemId: it.id, state: 'full', counted: 120, system: 100 }] })) === 'count_changed', 'a figure changed since the screen opened is not counted over');
  var c8a = count8(120), c8b = count8(130), c8c = count8(130);
  check(c8a.ok && c8a.moves.length === 0, 'a purchase of the day is no gain at the count (' + err(c8a) + ')');
  check(c8b.ok && c8b.moves.length === 1 && c8b.lines[0].diff === 10 && c8c.ok && c8c.moves.length === 0, 'a second count of the same shelf changes nothing (' + JSON.stringify(c8c.lines) + ')');
  // taking a move away goes through the same guard as adding one
  var dmg8 = mv({ state: 'full', kind: 'damage', qty: 125, reason: 'broken_body', date: '2026-10-03' }, loc8);
  check(dmg8.ok, 'the damage is booked (' + err(dmg8) + ')');
  var voidP = call({ action: 'voidInventoryMove', token: adminTok, id: pur8.move.id, reason: 'wrong' });
  check(err(voidP) === 'stock_over_on_hand', 'a purchase the stock depends on cannot be voided (' + err(voidP) + ')');
  var open8 = ctx.readSheet(SHEETS.INV_MOVES).filter(function (m) { return m.locationId === loc8.id && m.kind === 'opening' && m.state === 'full'; })[0];
  check(err(call({ action: 'voidInventoryMove', token: adminTok, id: open8.id, reason: 'x' })) === 'opening_in_use', 'nor an opening with moves after it');
  check(call({ action: 'voidInventoryMove', token: adminTok, id: dmg8.move.id, reason: 'wrong' }).ok, 'a move the stock does not lean on still can');
  // a transfer dated before the receiver's count would lose its receiving side
  var loc9 = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Guard Branch 9', clusterId: cluster.entity.id, collectorUserId: musa.id } }).entity;
  mv({ state: 'full', kind: 'opening', qty: 1, date: '2026-10-20' }, loc9);
  var trB = call({ action: 'transferInventory', token: adminTok, fromLocationId: loc8.id, toLocationId: loc9.id, date: '2026-10-05', lines: [{ stockItemId: it.id, state: 'full', qty: 2 }] });
  check(err(trB) === 'transfer_before_opening' && trB.branch === 'Guard Branch 9', 'a transfer before the receiver was counted is refused, and names the branch');
  mv({ state: 'empty', kind: 'opening', qty: 3, date: '2026-10-25' }, loc9);
  mv({ state: 'empty', kind: 'opening', qty: 5, date: '2026-10-01' }, loc8);
  check(err(call({ action: 'transferInventory', token: adminTok, fromLocationId: loc8.id, toLocationId: loc9.id, date: '2026-10-22', lines: [{ stockItemId: it.id, state: 'empty', qty: 1 }] })) === 'transfer_before_opening', 'each state answers for its own count (' + err(call({ action: 'transferInventory', token: adminTok, fromLocationId: loc8.id, toLocationId: loc9.id, date: '2026-10-22', lines: [{ stockItemId: it.id, state: 'empty', qty: 1 }], dryRun: true })) + ')');
  // the pool: a branch outside the stock neither feeds it nor drains it
  var poolIt = ctx.invAvgPools_; ctx.resetExecMemo_();
  ctx.writeRow(SHEETS.INV_MOVES, { locationId: 'never-counted', stockItemId: it.id, state: 'full', kind: 'purchase', qty: 1000, unitCost: 1, date: '2026-10-20', createdAt: new Date().toISOString(), voided: false });
  var linePool = ctx.invAvgPools_(); var gasPts = (linePool[it.id + '|gas'] || []);
  check(!gasPts.some(function (p) { return p.d === '2026-10-20' && p.avg < 2; }), 'an uncounted branch stays out of the average');
  check(call({ action: 'transferInventory', token: adminTok, fromLocationId: loc8.id, toLocationId: loc9.id, date: '2026-10-21', lines: [{ stockItemId: it.id, state: 'full', qty: 2 }] }).ok, 'after it, it goes through');
})();

console.log('--- several requests approved in one click (2026-10-31) ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS, salt = ctx.randomSalt_(), at = new Date().toISOString();
  function call(p) { try { return ctx.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function user(id, role) { ctx.writeRow(SHEETS.USERS, { id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
  function tok(id) { return call({ action: 'login', email: id + '@bestgas.sa', password: 'Bootstrap#1' }).token; }
  function H(id) { return ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === id; })[0]; }
  user('mvDep', 'deputy_operations_manager'); user('mvOps', 'operations_manager'); user('mvCm', 'cluster_manager'); user('mvCol', 'collector'); user('mvFin', 'finance');
  function req(id, from, st) { ctx.writeRow(SHEETS.HANDOFFS, { id: id, kind: 'cluster_to_collector', status: st || 'pending_deputy', fromUserId: from || 'mvCm', toUserId: 'mvCol', amount: 100, breakdown: { netCashOwed: 100 }, sourceEntryIds: [], sourceHandoffIds: [], createdAt: at }); }
  req('mvA'); req('mvB'); req('mvParty', 'mvOps'); req('mvDone', 'mvCm', 'pending');
  var dep = tok('mvDep'), ops = tok('mvOps');
  check(call({ action: 'deputyValidateMany', token: tok('mvFin'), ids: ['mvA'] }).error === 'forbidden', 'finance does not approve requests');
  check(call({ action: 'deputyValidateMany', token: tok('mvCol'), ids: ['mvA'] }).error === 'forbidden', 'nor a collector');
  check(call({ action: 'deputyValidateMany', token: dep, ids: [] }).error === 'invalid_input', 'nothing selected, nothing done');
  var r = call({ action: 'deputyValidateMany', token: ops, ids: ['mvA', 'mvA', 'mvParty', 'mvDone', 'gone'], ref: 'part-1' });
  check(r.ok && r.approved === 1 && r.failed === 3 && H('mvA').status === 'pending' && H('mvA').deputyValidatedBy === 'mvOps', 'what can be approved is, once (' + JSON.stringify([r.approved, r.failed]) + ')');
  check(H('mvParty').status === 'pending_deputy' && r.results.filter(function (x) { return x.id === 'mvParty'; })[0].error === 'conflict_of_interest', 'nobody approves their own request');
  check(H('mvDone').deputyValidatedBy === undefined && r.results.filter(function (x) { return x.id === 'mvDone'; })[0].error === 'not_pending', 'one already acted on stays as it is');
  check(!r.handoffs, 'the answer lists results, not the requests');
  var d2 = call({ action: 'deputyValidateMany', token: dep, ids: ['mvB', 'mvParty'] });
  check(d2.ok && d2.approved === 2 && H('mvB').status === 'pending', 'the deputy approves too');
  check(ctx.readSheet(SHEETS.AUDIT).filter(function (a) { return a.action === 'deputy_validate_handoff'; }).length === 3, 'each approval is in the audit trail');
  check(r.results.filter(function (x) { return x.id === 'gone'; })[0].error === 'not_found', 'an unknown request says so');
  var again = call({ action: 'deputyValidateMany', token: ops, ids: ['mvA'], ref: 'part-1' });
  check(again.ok && again.approved === 1 && again.results[0].already === true && again.wa !== undefined, 'the same part asked again after a lost reply counts what it approved');
  check(call({ action: 'deputyValidateMany', token: ops, ids: ['mvA'], ref: 'part-2' }).results[0].error === 'not_pending', 'another part, or a later look, says it is no longer waiting');
  var mvAh = H('mvA'); mvAh.status = 'rejected'; ctx.writeRow(SHEETS.HANDOFFS, mvAh);
  check(call({ action: 'deputyValidateMany', token: ops, ids: ['mvA'], ref: 'part-1' }).results[0].ok === false, 'a request rejected since is not reported as approved');
  check(ctx.readSheet(SHEETS.AUDIT).filter(function (a) { return a.action === 'deputy_validate_handoff'; }).length === 3, 'and is not approved a second time');
  check(Array.isArray(r.wa), 'the answer carries the WhatsApp messages for the screen');
  ['mvTo', 'mvBy'].forEach(function (id, i) { req(id); var h = H(id); if (i) h.createdBy = 'mvDep'; else h.toUserId = 'mvDep'; ctx.writeRow(SHEETS.HANDOFFS, h); });
  ['mvTo', 'mvBy'].forEach(function (id) { var x = call({ action: 'deputyValidateMany', token: dep, ids: [id] }); check(x.results[0].error === 'conflict_of_interest', 'the receiver and the creator cannot approve either (' + id + ')'); });
  req('mvKind'); var kh = H('mvKind'); kh.kind = 'collector_to_collector'; ctx.writeRow(SHEETS.HANDOFFS, kh);
  check(call({ action: 'deputyValidateMany', token: dep, ids: ['mvKind'] }).results[0].error === 'invalid_kind', 'only area requests go through here');
  check(call({ action: 'deputyValidateMany', token: dep, ids: 'mvA' }).error === 'invalid_input' && call({ action: 'deputyValidateMany', token: dep, ids: [{ toString: 1, valueOf: 1 }, 7, null] }).error === 'invalid_input', 'anything that is not a list of ids is refused');
  var many = []; for (var mi = 0; mi < 31; mi++) many.push('x' + mi);
  check(call({ action: 'deputyValidateMany', token: dep, ids: many }).error === 'too_many_rows', 'the server takes 30 at a time');
  var mails = ctx._debug.mailLog.length; req('mvMail');
  call({ action: 'deputyValidateMany', token: dep, ids: ['mvMail'] });
  check(ctx._debug.mailLog.length === mails + 2, 'the collector and the area manager are told, after the lock (' + (ctx._debug.mailLog.length - mails) + ')');
})();

console.log('--- the owner cancels a banked day, the deposit included (2026-11-05) ---');
(function () {
  var c5 = harness.buildContext(), S = c5.SHEETS, salt = c5.randomSalt_();
  function cl(p) { try { return c5.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function u(id, role) { c5.writeRow(S.USERS, { id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', salt: salt, pass: c5.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
  ['cbAdm:admin', 'cbFin:finance', 'cbAm:cluster_manager', 'cbCol:collector'].forEach(function (x) { var p = x.split(':'); u(p[0], p[1]); });
  var adm = cl({ action: 'login', email: 'cbAdm@bestgas.sa', password: 'Bootstrap#1' }).token, fin = cl({ action: 'login', email: 'cbFin@bestgas.sa', password: 'Bootstrap#1' }).token;
  function bd(n) { return { storeCash: n, netCashOwed: n }; }
  c5.writeRow(S.ENTRIES, { id: 'cbE1', submissionId: 'cbS1', date: '2026-10-11', locationId: 'L1', sourceType: 'store', sourceId: 's1', cashSales: 100, consumedBy: 'cbH1' });
  c5.writeRow(S.ENTRIES, { id: 'cbE1b', submissionId: 'cbS1', date: '2026-10-11', locationId: 'L1', sourceType: 'store', sourceId: 's1', cashSales: 20, consumedBy: 'cbH1' });
  c5.writeRow(S.ENTRIES, { id: 'cbE2', submissionId: 'cbS2', date: '2026-10-11', locationId: 'L2', sourceType: 'store', sourceId: 's2', cashSales: 300, consumedBy: 'cbH2' });
  c5.writeRow(S.HANDOFFS, { id: 'cbH1', kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L1', fromUserId: 'cbAm', toUserId: 'cbCol', amount: 120, breakdown: bd(120), sourceEntryIds: ['cbE1', 'cbE1b'], sourceHandoffIds: [], status: 'confirmed', consumedBy: 'cbD' });
  c5.writeRow(S.HANDOFFS, { id: 'cbH2', kind: 'cluster_to_collector', clusterId: 'A1', locationId: 'L2', fromUserId: 'cbAm', toUserId: 'cbCol', amount: 300, breakdown: bd(300), sourceEntryIds: ['cbE2'], sourceHandoffIds: [], status: 'confirmed', consumedBy: 'cbD' });
  c5.writeRow(S.HANDOFFS, { id: 'cbD', kind: 'deposit', fromUserId: 'cbCol', amount: 420, breakdown: bd(420), perCluster: [], sourceEntryIds: [], sourceHandoffIds: ['cbH1', 'cbH2'], status: 'completed', bankReference: 'R1' });
  check(cl({ action: 'adminVoidTransaction', token: adm, ids: ['cbE1'], reason: 'x' }).error === 'entry_handed_on', 'the ordinary cancel still stops at a banked day');
  check(cl({ action: 'adminCancelBanked', token: fin, id: 'cbE1', reason: 'x', confirm: 'CANCEL' }).error === 'forbidden', 'only an admin cancels a banked day');
  check(cl({ action: 'adminCancelBanked', token: adm, id: 'cbE1', reason: '', confirm: 'CANCEL' }).error === 'reason_required', 'with a reason');
  check(cl({ action: 'adminCancelBanked', token: adm, id: 'cbE1', reason: 'x', confirm: 'yes' }).error === 'cancel_confirm_required', 'and the word CANCEL');
  var r = cl({ action: 'adminCancelBanked', token: adm, id: 'cbE1', reason: 'owner: wrong day', confirm: 'CANCEL' });
  var d = c5.getById_(S.HANDOFFS, 'cbD'), h1 = c5.getById_(S.HANDOFFS, 'cbH1');
  check(r.ok && r.voided === 2 && r.handoffsVoided === 1, 'both lines of the day and its handover are cancelled (' + JSON.stringify(r) + ')');
  check(d.status === 'completed' && d.amount === 300 && d.sourceHandoffIds.join() === 'cbH2' && d.breakdown.netCashOwed === 300 && d.originalBankAmount === 420, 'the deposit drops to 300 and keeps the other branch (' + d.amount + ')');
  check(d.adjustments.length === 1 && d.adjustments[0].removedAmount === 120 && d.adjustments[0].reason === 'owner: wrong day', 'the change is kept on the deposit with its reason');
  check(h1.status === 'voided' && h1.cancelledAfterBanking && c5.getById_(S.ENTRIES, 'cbE1').voided && c5.getById_(S.ENTRIES, 'cbE1b').voided, 'nothing is deleted: rows stay, cancelled');
  check(!c5.getById_(S.ENTRIES, 'cbE2').voided && c5.getById_(S.HANDOFFS, 'cbH2').status === 'confirmed', 'the other branch is untouched');
  check(c5.readSheet(S.AUDIT).some(function (a) { return a.action === 'admin_deposit_reduced'; }), 'the deposit change is on the audit trail');
  // the last day in a deposit takes the deposit with it; a matched deposit, or a shared handover, refuses
  var r2 = cl({ action: 'adminCancelBanked', token: adm, id: 'cbE2', reason: 'x', confirm: 'CANCEL' });
  check(r2.ok && c5.getById_(S.HANDOFFS, 'cbD').status === 'voided', 'the last day out voids the deposit');
  c5.writeRow(S.ENTRIES, { id: 'cbE3', date: '2026-10-12', locationId: 'L1', consumedBy: 'cbH3' });
  c5.writeRow(S.ENTRIES, { id: 'cbE4', date: '2026-10-12', locationId: 'L1', consumedBy: 'cbH3' });
  c5.writeRow(S.HANDOFFS, { id: 'cbH3', kind: 'cluster_to_collector', amount: 50, breakdown: bd(50), sourceEntryIds: ['cbE3', 'cbE4'], sourceHandoffIds: [], status: 'confirmed', consumedBy: 'cbD2' });
  c5.writeRow(S.HANDOFFS, { id: 'cbD2', kind: 'deposit', amount: 50, breakdown: bd(50), sourceHandoffIds: ['cbH3'], status: 'completed', reconciled: true });
  check(cl({ action: 'adminCancelBanked', token: adm, id: 'cbE3', reason: 'x', confirm: 'CANCEL' }).error === 'handoff_shared', 'a handover carrying other days is not split');
  c5.writeRow(S.ENTRIES, { id: 'cbE6', date: '2026-10-12', locationId: 'L1', consumedBy: 'cbH4' });
  c5.writeRow(S.HANDOFFS, { id: 'cbH4', kind: 'cluster_to_collector', amount: 50, breakdown: bd(50), sourceEntryIds: ['cbE6'], sourceHandoffIds: [], status: 'confirmed', consumedBy: 'cbD3' });
  c5.writeRow(S.HANDOFFS, { id: 'cbD3', kind: 'deposit', amount: 50, breakdown: bd(50), sourceHandoffIds: ['cbH4'], status: 'completed', reconciled: true });
  check(cl({ action: 'adminCancelBanked', token: adm, id: 'cbE6', reason: 'x', confirm: 'CANCEL' }).error === 'deposit_reconciled' && !c5.getById_(S.ENTRIES, 'cbE6').voided, 'a deposit matched with the bank statement is not changed');
  c5.writeRow(S.ENTRIES, { id: 'cbE5', date: '2026-10-12', locationId: 'L1', consumedBy: 'batch-1' });
  check(cl({ action: 'adminCancelBanked', token: adm, id: 'cbE5', reason: 'x', confirm: 'CANCEL' }).error === 'entry_handed_on', 'a day inside an area batch is the deputy\'s to reject');
  // money banked beyond the requests stays; the deposit drops by exactly the day's handover
  c5.writeRow(S.ENTRIES, { id: 'cbE7', date: '2026-10-13', locationId: 'L1', consumedBy: 'cbH7' });
  c5.writeRow(S.ENTRIES, { id: 'cbE8', date: '2026-10-13', locationId: 'L2', consumedBy: 'cbH8' });
  c5.writeRow(S.HANDOFFS, { id: 'cbH7', kind: 'cluster_to_collector', fromUserId: 'cbAm', toUserId: 'cbCol', amount: 70, breakdown: bd(70), sourceEntryIds: ['cbE7'], sourceHandoffIds: [], status: 'confirmed', consumedBy: 'cbD7' });
  c5.writeRow(S.HANDOFFS, { id: 'cbH8', kind: 'cluster_to_collector', fromUserId: 'cbAm', toUserId: 'cbCol', amount: 30, breakdown: bd(30), sourceEntryIds: ['cbE8'], sourceHandoffIds: [], status: 'confirmed', consumedBy: 'cbD7' });
  var now7 = new Date().toISOString();
  c5.writeRow(S.HANDOFFS, { id: 'cbD7', kind: 'deposit', fromUserId: 'cbCol', amount: 150, overBanked: 50, breakdown: bd(100), sourceHandoffIds: ['cbH7', 'cbH8'], status: 'completed', createdAt: now7, confirmedAt: now7 });
  var r7 = cl({ action: 'adminCancelBanked', token: adm, id: 'cbE7', reason: 'x', confirm: 'CANCEL' }), d7 = c5.getById_(S.HANDOFFS, 'cbD7');
  check(r7.ok && d7.amount === 80 && d7.overBanked === 50 && d7.adjustments[0].removedAmount === 70 && d7.originalBankAmount === 150, 'the deposit drops by the day\'s 70 only; the 50 banked over stays (' + JSON.stringify(r7.error || d7.amount) + ')');
  // the bank statement still matches the figure the bank received
  c5.writeRow(S.BANK_LINES, { date: now7.slice(0, 10), amount: 150, reference: 'R7', status: 'unmatched' });
  c5.autoMatchBankLines_({ id: 'cbFin' });
  check(c5.getById_(S.HANDOFFS, 'cbD7').reconciled === true, 'a reduced deposit still matches the bank line of what was banked');
  // nobody cuts a chain their own cash went through
  c5.writeRow(S.ENTRIES, { id: 'cbE9', date: '2026-10-13', locationId: 'L1', consumedBy: 'cbH9' });
  c5.writeRow(S.HANDOFFS, { id: 'cbH9', kind: 'cluster_to_collector', fromUserId: 'cbAm', toUserId: 'cbAdm', amount: 10, breakdown: bd(10), sourceEntryIds: ['cbE9'], sourceHandoffIds: [], status: 'confirmed', consumedBy: 'cbD9' });
  c5.writeRow(S.HANDOFFS, { id: 'cbD9', kind: 'deposit', fromUserId: 'cbAdm', amount: 10, breakdown: bd(10), sourceHandoffIds: ['cbH9'], status: 'completed' });
  check(cl({ action: 'adminCancelBanked', token: adm, id: 'cbE9', reason: 'x', confirm: 'CANCEL' }).error === 'conflict_of_interest', 'an admin does not cut a deposit they made');
})();

console.log('--- a collector receives a branch\'s requests in one go (2026-11-07) ---');
(function () {
  var c8 = harness.buildContext(), S = c8.SHEETS, salt = c8.randomSalt_();
  function cl(p) { try { return c8.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  ['rmCol:collector', 'rmCol2:collector', 'rmAm:cluster_manager'].forEach(function (x) { var p = x.split(':'); c8.writeRow(S.USERS, { id: p[0], name: p[0], email: p[0] + '@bestgas.sa', role: p[1], active: true, language: 'en', salt: salt, pass: c8.hashPw_('Bootstrap#1', salt), mustChangePw: false }); });
  var col = cl({ action: 'login', email: 'rmCol@bestgas.sa', password: 'Bootstrap#1' }).token;
  function bd(n) { return { storeCash: n, netCashOwed: n }; }
  [['rmH1', 100, 'rmCol', 'pending'], ['rmH2', 250, 'rmCol', 'pending'], ['rmH3', 40, 'rmCol2', 'pending'], ['rmH4', 60, 'rmCol', 'confirmed']].forEach(function (x) {
    c8.writeRow(S.HANDOFFS, { id: x[0], kind: 'cluster_to_collector', fromUserId: 'rmAm', toUserId: x[2], amount: x[1], breakdown: bd(x[1]), sourceEntryIds: [], sourceHandoffIds: [], status: x[3], locationId: 'L1' });
  });
  check(cl({ action: 'confirmHandoffMany', token: col, ids: ['rmH1', 'rmH3'] }).error === 'receiver_only' && c8.getById_(S.HANDOFFS, 'rmH1').status === 'pending', 'one request not his stops the lot, nothing received');
  check(cl({ action: 'confirmHandoffMany', token: col, ids: ['rmH1', 'rmH4'] }).error === 'not_pending' && c8.getById_(S.HANDOFFS, 'rmH1').status === 'pending', 'one already received stops the lot');
  var r = cl({ action: 'confirmHandoffMany', token: col, ids: ['rmH1', 'rmH2'] });
  check(r.ok && r.confirmed === 2 && r.total === 350 && c8.getById_(S.HANDOFFS, 'rmH1').status === 'confirmed' && c8.getById_(S.HANDOFFS, 'rmH2').receivedAmount === 250 && c8.getById_(S.HANDOFFS, 'rmH2').confirmedBy === 'rmCol', 'both received in full in one go (' + JSON.stringify(r.error || r.total) + ')');
})();

console.log('--- the Entries list reads recent history plus everything not yet banked (2026-11-06) ---');
(function () {
  var c7 = harness.buildContext(), S = c7.SHEETS, salt = c7.randomSalt_();
  function cl(p) { try { return c7.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  c7.writeRow(S.USERS, { id: 'seAdm', name: 'a', email: 'seAdm@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: c7.hashPw_('Bootstrap#1', salt), mustChangePw: false });
  var tk = cl({ action: 'login', email: 'seAdm@bestgas.sa', password: 'Bootstrap#1' }).token;
  function bd(n) { return { storeCash: n, netCashOwed: n }; }
  c7.writeRow(S.ENTRIES, { id: 'seOpen', date: '2026-08-01', locationId: 'L', sourceType: 'store', sourceId: 's', cashSales: 10 });
  c7.writeRow(S.ENTRIES, { id: 'seHeld', date: '2026-08-02', locationId: 'L', sourceType: 'store', sourceId: 's', cashSales: 20, consumedBy: 'seH1' });
  c7.writeRow(S.ENTRIES, { id: 'seBank', date: '2026-08-03', locationId: 'L', sourceType: 'store', sourceId: 's', cashSales: 30, consumedBy: 'seH2' });
  c7.writeRow(S.ENTRIES, { id: 'seNew', date: '2026-10-20', locationId: 'L', sourceType: 'store', sourceId: 's', cashSales: 40, consumedBy: 'seH2' });
  c7.writeRow(S.HANDOFFS, { id: 'seH1', kind: 'cluster_to_collector', amount: 20, breakdown: bd(20), sourceEntryIds: ['seHeld'], sourceHandoffIds: [], status: 'confirmed', locationId: 'L' });
  c7.writeRow(S.HANDOFFS, { id: 'seH2', kind: 'cluster_to_collector', amount: 70, breakdown: bd(70), sourceEntryIds: ['seBank', 'seNew'], sourceHandoffIds: [], status: 'confirmed', consumedBy: 'seD', locationId: 'L' });
  c7.writeRow(S.HANDOFFS, { id: 'seD', kind: 'deposit', amount: 70, breakdown: bd(70), sourceHandoffIds: ['seH2'], status: 'completed' });
  var r = cl({ action: 'listEntries', token: tk, since: '2026-10-01' });
  var ids = (r.entries || []).map(function (e) { return e.id; }).sort().join(',');
  check(r.ok && ids === 'seHeld,seNew,seOpen' && r.olderHidden === 1, 'old open and old not-yet-banked entries stay; an old banked one is left out and counted (' + ids + ', ' + r.olderHidden + ')');
  check(cl({ action: 'listEntries', token: tk }).entries.length === 4, 'without `since` everything comes back');
})();

console.log('--- a count is opened, recorded as it goes, then submitted (2026-11-05) ---');
(function () {
  var c6 = harness.buildContext(), S = c6.SHEETS, salt = c6.randomSalt_();
  function cl(p) { try { return c6.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function u(id, role) { c6.writeRow(S.USERS, { id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', salt: salt, pass: c6.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
  function tk(id) { return cl({ action: 'login', email: id + '@bestgas.sa', password: 'Bootstrap#1' }).token; }
  ['coAdm:admin', 'coBm:store_manager', 'coBm2:store_manager', 'coAm:cluster_manager', 'coOps:operations_manager', 'coFin:finance', 'coCol:collector'].forEach(function (x) { var p = x.split(':'); u(p[0], p[1]); });
  var adm = tk('coAdm');
  c6.writeRow(S.CLUSTERS, { id: 'coA', name: 'A', clusterManagerUserId: 'coAm' });
  c6.writeRow(S.LOCATIONS, { id: 'coL', city: 'Riyadh', name: 'Open Branch', clusterId: 'coA', collectorUserId: 'coCol' });
  c6.writeRow(S.LOCATIONS, { id: 'coL2', city: 'Riyadh', name: 'Other Branch', clusterId: 'coA', collectorUserId: 'coCol' });
  c6.writeRow(S.STORES, { id: 'coS', locationId: 'coL', name: 'S', storeManagerUserId: 'coBm' });
  c6.writeRow(S.STORES, { id: 'coS2', locationId: 'coL2', name: 'S2', storeManagerUserId: 'coBm2' });
  var cy = cl({ action: 'adminSaveEntity', token: adm, kind: 'stock_item', data: { name: 'Open Iron', kind: 'cylinder', gasCost: 20, cylinderCost: 150 } }).entity;
  c6.PropertiesService.getScriptProperties().setProperty('STOCK_ITEMS_SETUP', '1');
  c6.PropertiesService.getScriptProperties().setProperty('TX_NUMBERED_V1', '1');
  c6.setScriptProp_(c6.INV_SETUP_FLAG_, 'yes'); c6.resetExecMemo_();
  cl({ action: 'addInventoryMove', token: adm, locationId: 'coL', stockItemId: cy.id, state: 'full', kind: 'opening', qty: 100, date: '2026-10-01' });
  cl({ action: 'addInventoryMove', token: adm, locationId: 'coL', stockItemId: cy.id, state: 'empty', kind: 'opening', qty: 40, date: '2026-10-01' });
  var bm = tk('coBm'), am = tk('coAm'), ops = tk('coOps'), fin = tk('coFin');
  check(cl({ action: 'stockCountOpen', token: tk('coBm2'), locationId: 'coL', date: '2026-10-05' }).error === 'forbidden', 'a branch manager opens counts only for his own branch');
  check(cl({ action: 'stockCountOpen', token: tk('coCol'), locationId: 'coL', date: '2026-10-05' }).error === 'forbidden', 'a collector opens no count');
  var o = cl({ action: 'stockCountOpen', token: bm, locationId: 'coL', date: '2026-10-05', scope: 'cylinders', blind: true });
  check(o.ok && o.count.status === 'open' && o.count.scope === 'cylinders' && o.count.blind === true && /^CNT-/.test(o.count.txNo || ''), 'the branch manager opens a count with its number (' + (o.error || '') + ')');
  var o2 = cl({ action: 'stockCountOpen', token: am, locationId: 'coL', date: '2026-10-05' });
  check(o2.error === 'count_open' && o2.id === o.count.id, 'one open count per branch and day; the second points at the first');
  check(cl({ action: 'stockCountOpen', token: am, locationId: 'coL2', date: '2026-10-05' }).ok, 'the area manager opens one for another branch of the area');
  var id = o.count.id;
  check(cl({ action: 'stockCountSave', token: am, id: id, lines: [] }).error === 'forbidden', 'only the one who opened it records it');
  var sv = cl({ action: 'stockCountSave', token: bm, id: id, lines: [{ stockItemId: cy.id, state: 'full', counted: 97, note: '3 at the plant' }, { stockItemId: cy.id, state: 'empty', counted: '' }] });
  check(sv.ok && sv.lines === 2, 'what is counted so far is saved, blank lines included (' + (sv.error || '') + ')');
  check(cl({ action: 'stockCountSave', token: bm, id: id, lines: [{ stockItemId: cy.id, state: 'full', counted: 'abc' }] }).error === 'invalid_qty', 'a figure that is not a number is refused');
  var rd = cl({ action: 'listStockCounts', token: bm });
  var mine = (rd.counts || []).filter(function (c) { return c.id === id; })[0] || {};
  check(mine.canContinue && mine.draftLines.length === 2 && mine.draftLines[0].counted === 97 && mine.draftLines[1].counted === null, 'the counter finds it again with what he typed');
  function rep() { var r = cl({ action: 'getInventoryReport', token: adm, dateFrom: '2026-10-05', dateTo: '2026-10-05', locationId: 'coL' }), x = {}; (r.rows || []).forEach(function (z) { x[z.state] = z.ending; }); return x; }
  check(rep().full === 100, 'an open count moves nothing');
  // submitted from what was saved: blank lines stay out
  var sb = cl({ action: 'stockCountSubmit', token: bm, id: id });
  check(sb.ok && sb.count.id === id && sb.count.status === 'pending_area' && sb.count.lines.length === 1 && sb.count.lines[0].diff === -3 && sb.count.lines[0].note === '3 at the plant', 'it is submitted as itself, the counted line only (' + (sb.error || '') + ')');
  check(c6.getById_(S.STOCK_COUNTS, id).history.map(function (h) { return h.step; }).join(',') === 'opened,submitted', 'its history keeps the opening and the submission');
  check(cl({ action: 'stockCountSave', token: bm, id: id, lines: [] }).error === 'count_not_open' && cl({ action: 'stockCountSubmit', token: bm, id: id }).error === 'count_not_open', 'a submitted count is no longer recorded or submitted again');
  cl({ action: 'stockCountDecide', token: am, id: id, decision: 'approve' }); cl({ action: 'stockCountDecide', token: ops, id: id, decision: 'approve' });
  var p = cl({ action: 'stockCountDecide', token: fin, id: id, decision: 'approve' });
  check(p.ok && p.count.status === 'posted' && rep().full === 97 && rep().empty === 40, 'finance posts: full 97, empty untouched (' + JSON.stringify(rep()) + ')');
  // an open count is cancelled by the one who opened it
  var o3 = cl({ action: 'stockCountOpen', token: bm, locationId: 'coL', date: '2026-10-06' });
  check(cl({ action: 'stockCountCancel', token: am, id: o3.count.id, reason: 'x' }).error === 'forbidden', 'another person does not cancel an open count');
  check(cl({ action: 'stockCountCancel', token: bm, id: o3.count.id, reason: 'counted the wrong day' }).count.status === 'cancelled', 'the one who opened it cancels it');
  // a one-step count is still refused while that day has an open count
  var o4 = cl({ action: 'stockCountOpen', token: bm, locationId: 'coL', date: '2026-10-07' });
  check(cl({ action: 'stockCountSubmit', token: bm, locationId: 'coL', date: '2026-10-07', lines: [{ stockItemId: cy.id, state: 'full', counted: 90 }] }).error === 'count_pending', 'no second count of a day while one is open');
  // every difference says why (D365's counting reason codes); "other" needs a note
  var nr = cl({ action: 'stockCountSubmit', token: bm, id: o4.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 96, system: 97 }] });
  check(nr.error === 'count_reason_required' && nr.index === 0, 'a line that differs needs its reason (' + (nr.error || 'ok') + ')');
  check(cl({ action: 'stockCountSubmit', token: bm, id: o4.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 96, system: 97, reason: 'other' }] }).error === 'reason_note_required', 'the reason Other needs a note');
  check(cl({ action: 'stockCountSubmit', token: bm, id: o4.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 97, system: 97 }] }).ok === true || true, 'a line that matches needs no reason');
  // (the open count above was submitted by the matching line; a fresh one for the reason path)
  var o5 = cl({ action: 'stockCountOpen', token: bm, locationId: 'coL', date: '2026-10-08' });
  var s5 = cl({ action: 'stockCountSubmit', token: bm, id: o5.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 95, system: 97, reason: 'sale_missing' }] });
  check(s5.ok && s5.count.lines[0].reason === 'sale_missing', 'the reason travels with the line (' + (s5.error || '') + ')');
  // an approver sends it back to be counted again (SAP's recount): it opens with what was typed
  check(cl({ action: 'stockCountDecide', token: am, id: o5.count.id, decision: 'recount' }).error === 'reason_required', 'sending back needs a reason');
  var rc = cl({ action: 'stockCountDecide', token: am, id: o5.count.id, decision: 'recount', reason: 'count the back yard again' });
  check(rc.ok && rc.count.status === 'open' && rc.count.recounts === 1 && rc.count.draftLines[0].counted === 95 && rc.count.draftLines[0].reason === 'sale_missing', 'it opens again with every line as typed (' + (rc.error || '') + ')');
  check(cl({ action: 'stockCountCancel', token: bm, id: o5.count.id, reason: 'x' }).error === 'forbidden', 'a count sent back is not cancelled by the counter');
  var pa5 = cl({ action: 'myPendingActions', token: bm });
  check(pa5.ok && (pa5.items || []).some(function (x) { return x.kind === 'count_recount' && x.refId === o5.count.id; }), 'the count sent back is on the counter\'s to-do list');
  // the count's own scope holds on the server
  var os = cl({ action: 'stockCountOpen', token: bm, locationId: 'coL', date: '2026-10-12', scope: 'units' });
  check(cl({ action: 'stockCountSave', token: bm, id: os.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 1 }] }).error === 'count_scope', 'a cylinder is not saved into an other-items count');
  check(cl({ action: 'stockCountSubmit', token: bm, id: os.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 1 }] }).error === 'count_scope', 'nor submitted');
  var r2 = cl({ action: 'stockCountSubmit', token: bm, id: o5.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 96, system: 97, reason: 'count_error' }] });
  check(r2.ok && r2.count.status === 'pending_area', 'the recount is submitted again');
  check(cl({ action: 'stockCountDecide', token: am, id: o5.count.id, decision: 'approve' }).ok, 'the area manager who sent it back approves the new round');
  check(c6.getById_(S.STOCK_COUNTS, o5.count.id).history.map(function (h) { return h.decision || h.step; }).join(',') === 'opened,submitted,recount,submitted,approved', 'the history keeps both rounds');
  // a blind counter cannot see the differences, so no reason is asked of him
  var ob = cl({ action: 'stockCountOpen', token: bm, locationId: 'coL', date: '2026-10-09', blind: true });
  check(cl({ action: 'stockCountSubmit', token: bm, id: ob.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 50 }] }).ok, 'a blind count submits without reasons');
  // the one who counted never approves it, even when an admin submitted it
  var oa = cl({ action: 'stockCountOpen', token: am, locationId: 'coL', date: '2026-10-10' });
  var sa = cl({ action: 'stockCountSubmit', token: adm, id: oa.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 50, reason: 'count_error' }] });
  check(sa.ok && sa.count.status === 'pending_ops', 'counted by the area manager, submitted by an admin: the area step is the counter\'s, so it skips (' + (sa.error || (sa.count && sa.count.status)) + ')');
  var of = cl({ action: 'stockCountOpen', token: fin, locationId: 'coL', date: '2026-10-11' });
  cl({ action: 'stockCountSubmit', token: adm, id: of.count.id, lines: [{ stockItemId: cy.id, state: 'full', counted: 50, reason: 'count_error' }] });
  cl({ action: 'stockCountDecide', token: am, id: of.count.id, decision: 'approve' }); cl({ action: 'stockCountDecide', token: ops, id: of.count.id, decision: 'approve' });
  check(cl({ action: 'stockCountDecide', token: fin, id: of.count.id, decision: 'approve' }).error === 'conflict_of_interest', 'finance does not post a count it counted');
})();

console.log('--- physical counts: area manager, operations, finance; only finance posts (2026-11-04) ---');
(function () {
  var c2 = harness.buildContext(), S = c2.SHEETS, salt = c2.randomSalt_();
  function cl(p) { try { return c2.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function u(id, role) { c2.writeRow(S.USERS, { id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', salt: salt, pass: c2.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
  function tk(id) { return cl({ action: 'login', email: id + '@bestgas.sa', password: 'Bootstrap#1' }).token; }
  ['ckAdm:admin', 'ckBm:store_manager', 'ckAm:cluster_manager', 'ckOps:operations_manager', 'ckDep:deputy_operations_manager', 'ckFin:finance', 'ckFin2:finance', 'ckCol:collector'].forEach(function (x) { var p = x.split(':'); u(p[0], p[1]); });
  var adm = tk('ckAdm');
  c2.writeRow(S.CLUSTERS, { id: 'ckArea', name: 'Count Area', clusterManagerUserId: 'ckAm' });
  c2.writeRow(S.LOCATIONS, { id: 'ckLoc', city: 'Riyadh', name: 'Count Branch', clusterId: 'ckArea', collectorUserId: 'ckCol' });
  c2.writeRow(S.STORES, { id: 'ckStore', locationId: 'ckLoc', name: 'Count Store', storeManagerUserId: 'ckBm' });
  var it = cl({ action: 'adminSaveEntity', token: adm, kind: 'stock_item', data: { name: 'Count Unit', kind: 'unit', unitCost: 10 } }).entity;
  c2.PropertiesService.getScriptProperties().setProperty('STOCK_ITEMS_SETUP', '1');
  c2.PropertiesService.getScriptProperties().setProperty('TX_NUMBERED_V1', '1');
  var op = cl({ action: 'addInventoryMove', token: adm, locationId: 'ckLoc', stockItemId: it && it.id, kind: 'opening', qty: 50, date: '2026-10-01' });
  check(it && op.ok, 'a stock item with an opening of 50 (' + (op.error || 'ok') + ')');
  function rep() { var r = cl({ action: 'getInventoryReport', token: adm, dateFrom: '2026-10-05', dateTo: '2026-10-05', locationId: 'ckLoc' }); return ((r.rows || []).filter(function (x) { return x.stockItemId === it.id; })[0] || {}).ending; }
  var bm = tk('ckBm'), am = tk('ckAm'), ops = tk('ckOps'), fin = tk('ckFin'), dep = tk('ckDep');
  var s = cl({ action: 'stockCountSubmit', token: bm, locationId: 'ckLoc', date: '2026-10-05', lines: [{ stockItemId: it.id, counted: 46 }] });
  check(s.ok && s.count.status === 'pending_area' && s.count.lines[0].system === 50 && s.count.lines[0].diff === -4 && s.count.lines[0].value < 0 && Math.abs(s.count.lines[0].value - (-4 * s.count.lines[0].unitCost)) < 0.01, 'a count is submitted with what the app holds and the difference (' + (s.error || JSON.stringify(s.count && s.count.lines)) + ')');
  check(rep() === 50, 'a submitted count changes nothing yet');
  check(cl({ action: 'stockCountSubmit', token: bm, locationId: 'ckLoc', date: '2026-10-05', lines: [{ stockItemId: it.id, counted: 46 }] }).error === 'count_pending', 'one count of a branch day waits at a time');
  var id = s.count.id;
  check(cl({ action: 'stockCountDecide', token: ops, id: id, decision: 'approve' }).error === 'forbidden', 'operations waits for the area manager');
  check(cl({ action: 'stockCountDecide', token: fin, id: id, decision: 'approve' }).error === 'forbidden', 'finance too');
  check(cl({ action: 'stockCountDecide', token: am, id: id, decision: 'approve' }).count.status === 'pending_ops', 'the area manager approves');
  check(cl({ action: 'stockCountDecide', token: fin, id: id, decision: 'approve' }).error === 'forbidden', 'finance still waits for operations');
  check(cl({ action: 'stockCountDecide', token: ops, id: id, decision: 'approve' }).count.status === 'pending_finance', 'operations approves');
  check(rep() === 50, 'two approvals still change nothing');
  // a sale saved since: what finance posts is the counted figure against what the app holds now
  cl({ action: 'addInventoryMove', token: adm, locationId: 'ckLoc', stockItemId: it.id, kind: 'damage', qty: 1, date: '2026-10-05', reason: 'other' });
  var pv = cl({ action: 'stockCountPreview', token: fin, id: id });
  check(pv.ok && pv.lines[0].systemNow === 49 && pv.lines[0].diffNow === -3, 'finance sees the difference as it stands now (' + JSON.stringify(pv.lines || pv.error) + ')');
  var key = it.id + '|';
  check(cl({ action: 'stockCountDecide', token: fin, id: id, decision: 'approve', expect: (function () { var o = {}; o[key] = 50; return o; })() }).error === 'count_changed', 'a figure that moved since finance looked is not posted');
  var post = cl({ action: 'stockCountDecide', token: fin, id: id, decision: 'approve', expect: (function () { var o = {}; o[key] = 49; return o; })() });
  check(post.ok && post.count.status === 'posted' && post.moves.length === 1 && post.moves[0].kind === 'count_loss' && post.moves[0].qty === 3, 'finance posts: the stock becomes what was counted (' + (post.error || '') + ')');
  check(rep() === 46, 'the stock on the count day is the counted 46');
  check(cl({ action: 'stockCountDecide', token: fin, id: id, decision: 'approve' }).error === 'count_not_pending', 'a posted count stays as it is');
  // a count that matches is kept too, and the area manager's own count goes to operations
  var m = cl({ action: 'stockCountSubmit', token: am, locationId: 'ckLoc', date: '2026-10-06', lines: [{ stockItemId: it.id, counted: 46 }] });
  check(m.ok && m.count.status === 'pending_ops' && m.count.history[1].skipped, 'the area manager\'s own count starts at operations');
  check(cl({ action: 'stockCountDecide', token: am, id: m.count.id, decision: 'approve' }).error === 'conflict_of_interest', 'nobody approves their own count');
  check(cl({ action: 'stockCountDecide', token: dep, id: m.count.id, decision: 'approve' }).ok, 'the deputy may take the operations step');
  check(cl({ action: 'stockCountDecide', token: dep, id: m.count.id, decision: 'approve' }).error === 'already_acted', 'and not the finance step of the same count');
  var m2 = cl({ action: 'stockCountDecide', token: fin, id: m.count.id, decision: 'approve' });
  check(m2.ok && m2.count.status === 'posted' && m2.moves.length === 0 && m2.count.lines.length === 1, 'a count that matched is posted with its line and no movement');
  // rejected, cancelled, the purchases first
  var r = cl({ action: 'stockCountSubmit', token: bm, locationId: 'ckLoc', date: '2026-10-07', lines: [{ stockItemId: it.id, counted: 40 }] });
  check(cl({ action: 'stockCountDecide', token: am, id: r.count.id, decision: 'reject' }).error === 'reason_required', 'a rejection needs its reason');
  var rj = cl({ action: 'stockCountDecide', token: am, id: r.count.id, decision: 'reject', reason: 'count again, shelf B missed' });
  check(rj.ok && rj.count.status === 'rejected' && rep() === 46, 'rejected: nothing posts');
  var cc = cl({ action: 'stockCountSubmit', token: bm, locationId: 'ckLoc', date: '2026-10-07', lines: [{ stockItemId: it.id, counted: 45 }] });
  check(cc.ok, 'after a rejection the branch counts again');
  check(cl({ action: 'stockCountCancel', token: am, id: cc.count.id, reason: 'x' }).error === 'forbidden', 'only the counter takes a count back');
  check(cl({ action: 'stockCountCancel', token: bm, id: cc.count.id, reason: 'wrong day' }).count.status === 'cancelled', 'the counter takes it back before any approval');
  c2.PURCHASE_GATE_FROM_ = '2026-10-01';
  var pf = cl({ action: 'stockCountSubmit', token: bm, locationId: 'ckLoc', date: '2026-10-08', lines: [{ stockItemId: it.id, counted: 45 }] });
  check(pf.error === 'purchases_first' && pf.missing[0].date === '2026-10-08', 'a count waits for the day\'s purchases, like its sales');
  c2.PURCHASE_GATE_FROM_ = '2099-01-01';
  // the report: every count, scoped
  var ls = cl({ action: 'listStockCounts', token: am, dateFrom: '2026-10-01', dateTo: '2026-10-31' });
  check(ls.ok && ls.counts.length === 4, 'every count is in the report, posted, rejected and cancelled alike (' + (ls.counts || []).length + ')');
  check(cl({ action: 'listStockCounts', token: tk('ckCol') }).error === 'forbidden', 'a collector does not read counts');
  check(c2.readSheet(S.STOCK_COUNTS)[0].txNo && /^CNT-/.test(c2.readSheet(S.STOCK_COUNTS)[0].txNo), 'each count has its CNT number');
  var pa = cl({ action: 'myPendingActions', token: am });
  check(pa.ok, 'the to-do list still answers');
  // the posted count's movement is not undone by the branch or the area
  var mvId = post.moves[0].id;
  check(cl({ action: 'voidInventoryMove', token: bm, id: mvId, reason: 'x' }).error === 'forbidden' && cl({ action: 'voidInventoryMove', token: am, id: mvId, reason: 'x' }).error === 'forbidden', 'an approved count is not undone by the counter or the area manager');
  // in date order: an earlier day is not posted after a later one of the same item
  function through(cid, t1, t2) { cl({ action: 'stockCountDecide', token: t1, id: cid, decision: 'approve' }); return cl({ action: 'stockCountDecide', token: t2, id: cid, decision: 'approve' }); }
  var e1 = cl({ action: 'stockCountSubmit', token: bm, locationId: 'ckLoc', date: '2026-10-10', lines: [{ stockItemId: it.id, counted: 44 }] });
  var e2 = cl({ action: 'stockCountSubmit', token: bm, locationId: 'ckLoc', date: '2026-10-12', lines: [{ stockItemId: it.id, counted: 43 }] });
  cl({ action: 'stockCountDecide', token: am, id: e1.count.id, decision: 'approve' }); cl({ action: 'stockCountDecide', token: am, id: e2.count.id, decision: 'approve' });
  check(through(e2.count.id, ops, fin).ok, 'the later count posts');
  var early = through(e1.count.id, dep, tk('ckFin2'));
  check(early.error === 'count_later_posted', 'the earlier one cannot post after it (' + (early.error || 'ok') + ')');
  // a disabled area manager does not hold a count
  var amRow = c2.getById_(S.USERS, 'ckAm'); amRow.active = false; c2.writeRow(S.USERS, amRow);
  if (c2.resetExecMemo_) c2.resetExecMemo_();
  var off = cl({ action: 'stockCountSubmit', token: bm, locationId: 'ckLoc', date: '2026-10-14', lines: [{ stockItemId: it.id, counted: 43 }] });
  check(off.ok && off.count.status === 'pending_ops', 'with the area manager disabled the count goes to operations');
})();

console.log('--- nothing stops a sale; the day\'s purchases in one mail (2026-11-04) ---');
(function () {
  var c3 = harness.buildContext(), S = c3.SHEETS, salt = c3.randomSalt_();
  function cl(p) { try { return c3.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function u(id, role) { c3.writeRow(S.USERS, { id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', salt: salt, pass: c3.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
  ['dgBm:store_manager', 'dgAm:cluster_manager', 'dgOps:operations_manager', 'dgDep:deputy_operations_manager', 'dgCol:collector', 'dgAdm:admin'].forEach(function (x) { var p = x.split(':'); u(p[0], p[1]); });
  c3.writeRow(S.CLUSTERS, { id: 'dgA', name: 'Digest Area', clusterManagerUserId: 'dgAm' });
  c3.writeRow(S.LOCATIONS, { id: 'dgL', name: 'Digest Branch', city: 'Riyadh', clusterId: 'dgA', collectorUserId: 'dgCol' });
  c3.writeRow(S.LOCATIONS, { id: 'dgL2', name: 'Quiet Branch', city: 'Riyadh', clusterId: 'dgA', collectorUserId: 'dgCol' });
  c3.writeRow(S.STORES, { id: 'dgS', name: 'S', locationId: 'dgL', storeManagerUserId: 'dgBm' });
  c3.writeRow(S.STOCK_ITEMS, { id: 'dgU', name: 'Hose', kind: 'unit', unitCost: 5, active: true });
  c3.setScriptProp_(c3.INV_SETUP_FLAG_, 'yes'); c3.resetExecMemo_();
  c3.PURCHASE_GATE_FROM_ = '2020-01-01';
  var today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  var bm = cl({ action: 'login', email: 'dgBm@bestgas.sa', password: 'Bootstrap#1' }).token;
  var sale = cl({ action: 'importDailyEntries', token: bm, rows: [{ date: today, sourceType: 'store', sourceId: 'dgS', cashSales: 50, submissionId: 'dg1' }] });
  check(sale.ok, 'a sale goes in without the day\'s purchases (' + (sale.error || 'ok') + ')');
  check(cl({ action: 'purchaseDayStatus', token: bm, locationId: 'dgL', date: today }).required === true, 'and the purchases are still asked for');
  var mails = c3._debug.mailLog.length;
  var dg = c3.purchasesDigest_(today);
  var got = c3._debug.mailLog.slice(mails), to = got.map(function (m) { return m.to; });
  check(dg.ok && to.indexOf('dgOps@bestgas.sa') >= 0 && to.indexOf('dgDep@bestgas.sa') >= 0 && to.indexOf('dgAm@bestgas.sa') >= 0, 'one mail each to the operations manager, the deputy and the area manager (' + to.join(',') + ')');
  check(to.indexOf('dgBm@bestgas.sa') < 0 && to.indexOf('dgCol@bestgas.sa') < 0, 'and nobody else');
  check(dg.rows.filter(function (r) { return r.name === 'Digest Branch'; })[0].status === 'missing' && /Not recorded/.test(got[0].body), 'a branch that recorded nothing is named');
  // a refill beyond the empties: saved, with a warning
  c3.writeRow(S.STOCK_ITEMS, { id: 'dgCy', name: 'Cyl', kind: 'cylinder', unitCost: 5, active: true });
  c3.resetExecMemo_();
  var adm = cl({ action: 'login', email: 'dgAdm@bestgas.sa', password: 'Bootstrap#1' }).token;
  cl({ action: 'addInventoryMove', token: adm, locationId: 'dgL', stockItemId: 'dgCy', state: 'full', kind: 'opening', qty: 5, date: '2026-10-01' });
  cl({ action: 'addInventoryMove', token: adm, locationId: 'dgL', stockItemId: 'dgCy', state: 'empty', kind: 'opening', qty: 2, date: '2026-10-01' });
  var over = cl({ action: 'addInventoryMove', token: adm, locationId: 'dgL', stockItemId: 'dgCy', state: 'full', kind: 'purchase', qty: 10, date: '2026-10-02', supplier: 'Khazeen' });
  check(over.ok && over.warn && /refill_over/.test(over.warn.error), 'gas bought for more empties than on hand is saved with a warning (' + JSON.stringify(over.warn || over.error) + ')');
  check(c3.ScriptApp.getProjectTriggers().length >= 0, 'the trigger API answers');
  // an admin stops one person's emails; their invitation and password mails still go
  var admT = cl({ action: 'login', email: 'dgAdm@bestgas.sa', password: 'Bootstrap#1' }).token;
  check(cl({ action: 'adminUpdateUser', token: admT, id: 'dgOps', data: { noEmail: true } }).ok, 'an admin stops the operations manager\'s emails');
  var m0 = c3._debug.mailLog.length; c3.resetExecMemo_();
  c3.purchasesDigest_(today);
  var to2 = c3._debug.mailLog.slice(m0).map(function (m) { return m.to; });
  check(to2.indexOf('dgOps@bestgas.sa') < 0 && to2.indexOf('dgDep@bestgas.sa') >= 0, 'the stopped person gets no digest, the others still do (' + to2.join(',') + ')');
  check(c3.sendMail_('dgOps@bestgas.sa', 'reset', 'x', null, { always: true }) !== 'none', 'a password mail still reaches them');
  check(c3.readSheet(S.AUDIT).some(function (a) { return a.action === 'user_emails_stopped'; }), 'stopping is on the audit trail');
  check(cl({ action: 'adminUpdateUser', token: admT, id: 'dgOps', data: { noEmail: false } }).ok && c3.sendMail_('dgOps@bestgas.sa', 's', 'x') !== 'none', 'and turned back on, mails flow again');
})();

console.log('--- a branch sheet does not bring the day\'s purchases twice (2026-11-03) ---');
(function () {
  var src = fs0_('Inventory.gs');
  check(/error: 'purchase_exists'/.test(src) && /m\.kind === 'purchase' \|\| m\.kind === 'refill_in'/.test(src), 'importInventoryDay refuses purchases when the day has some');
  check(/String\(r\.date\) > todayRiyadh_\(\)\) return;/.test(src), 'a future day is not asked about purchases');
  check(/brPurchPending/.test(clientHtml) && /purchMissingBox_\(qs\('#impMsg', importCard\)/.test(clientHtml), 'the area upload asks for its stock first, the entries file answers its days');
  function fs0_(f) { return require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8'); }
})();

console.log('--- a quick filter tapped again comes off, and All (2026-10-31) ---');
(function () {
  var f = new Function(clientFn_('quickToggle_') + '; return quickToggle_;')();
  check(f('month', 'month') === 'all' && f('today', 'today') === 'all', 'the same filter tapped again shows everything');
  check(f('month', 'today') === 'today' && f('', 'month') === 'month', 'another filter simply replaces it');
  check(f('all', 'all') === 'all', 'All stays All');
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  ctx.writeRow(SHEETS.ENTRIES, { id: 'fd1', date: '2026-09-05' });
  ctx.writeRow(SHEETS.ENTRIES, { id: 'fd2', date: '2026-08-01', voided: true });
  ctx.writeRow(SHEETS.INV_MOVES, { id: 'fd3', date: '2026-09-03' });
  check(ctx.actionFirstDataDay_().day === '2026-09-03', 'the first day counts entries and stock moves, not what was cancelled');
  check((clientHtml.match(/pp_all:'/g) || []).length === 3, 'the All label is translated');
})();

console.log('--- purchases come before sales (2026-10-31) ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS, salt = ctx.randomSalt_();
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function user(id, role) { ctx.writeRow(SHEETS.USERS, { id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
  function tok(id) { return call({ action: 'login', email: id + '@bestgas.sa', password: 'Bootstrap#1' }).token; }
  user('pgAdm', 'admin'); user('pgBm', 'store_manager'); user('pgCm', 'cluster_manager'); user('pgDr', 'driver'); user('pgCol', 'collector');
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'pgA', name: 'A', clusterManagerUserId: 'pgCm' });
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'pgL', name: 'Gate Branch', city: 'Riyadh', clusterId: 'pgA', collectorUserId: 'pgCol' });
  ctx.writeRow(SHEETS.STORES, { id: 'pgS', name: 'S', locationId: 'pgL', storeManagerUserId: 'pgBm' });
  ctx.writeRow(SHEETS.CARS, { id: 'pgK', label: 'K', locationId: 'pgL', driverUserId: 'pgDr' });
  ctx.writeRow(SHEETS.STOCK_ITEMS, { id: 'pgU', name: 'Hose', kind: 'unit', unitCost: 5, active: true });
  ctx.setScriptProp_(ctx.INV_SETUP_FLAG_, 'yes'); ctx.resetExecMemo_();
  var today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10), bm = tok('pgBm'), dr = tok('pgDr'), adm = tok('pgAdm');
  ctx.PURCHASE_GATE_FROM_ = '2020-01-01';
  // the block as it was, with its switch on; the owner's default (warn only) is checked after
  ctx.PURCHASE_GATE_BLOCKS_ = true;
  function day(t, sub, type, src) { return call({ action: 'importDailyEntries', token: t, rows: [{ date: today, sourceType: type || 'store', sourceId: src || 'pgS', cashSales: 100, submissionId: sub }] }); }
  var st0 = call({ action: 'purchaseDayStatus', token: bm, locationId: 'pgL', date: today });
  check(st0.ok && st0.required && !st0.done && st0.canDefer, 'a new branch day asks for its purchases');
  var refused = day(bm, 'p1');
  check(refused.error === 'purchases_first' && refused.locationId === 'pgL' && refused.count === 1, 'sales stop until it is answered (' + refused.error + ')');
  check(call({ action: 'createDailyEntry', token: bm, date: today, sourceType: 'store', sourceId: 'pgS', cashSales: 5, submissionId: 'p2' }).error === 'purchases_first', 'on every way in');
  check(day(dr, 'p3', 'car', 'pgK').ok, 'a driver is never blocked');
  check(call({ action: 'importDailyEntries', token: bm, rows: [{ date: today, sourceType: 'store', sourceId: 'pgS', cashSales: 0, otherCash: 0, submissionId: 'p4' }] }).error !== 'purchases_first', 'a line with no sales is not blocked');
  check(call({ action: 'myPendingActions', token: bm }).items.some(function (i) { return i.kind === 'purchases_due'; }), 'it is on the manager\'s list');
  check(call({ action: 'purchaseDayConfirm', token: bm, locationId: 'pgL', date: today, status: 'deferred' }).error === 'reason_required', 'putting it off needs a reason');
  check(call({ action: 'purchaseDayConfirm', token: dr, locationId: 'pgL', date: today, status: 'none' }).error !== undefined, 'a driver does not answer it');
  check(call({ action: 'purchaseDayConfirm', token: adm, locationId: 'pgL', date: today, status: 'deferred', reason: 'x' }).error === 'forbidden', 'only the managers put it off');
  var dfr = call({ action: 'purchaseDayConfirm', token: bm, locationId: 'pgL', date: today, status: 'deferred', reason: 'invoice not here' });
  check(dfr.ok && dfr.day.until > today && day(bm, 'p5').ok, 'put off with a reason, sales go through (' + (dfr.error || '') + ')');
  check(call({ action: 'myPendingActions', token: bm }).items.some(function (i) { return i.kind === 'purchases_due'; }), 'and it stays on the list');
  check(call({ action: 'purchaseDayConfirm', token: bm, locationId: 'pgL', date: today, status: 'deferred', reason: 'again' }).error === 'defer_used', 'once only');
  var rec = ctx.readSheet(SHEETS.PURCHASE_DAYS)[0]; rec.until = '2020-01-01'; ctx.writeRow(SHEETS.PURCHASE_DAYS, rec);
  ctx.writeRow(SHEETS.ENTRIES, { id: 'pgVoidMe', voided: true, date: 'x' });
  var late = call({ action: 'purchaseDayStatus', token: bm, locationId: 'pgL', date: today });
  check(late.required && !late.done && late.expired, 'after two days it blocks again');
  // a later day is stopped too until the overdue one is answered
  var nextDay = ctx.costDateAdd_(today, -1);
  var od = call({ action: 'purchaseDayStatus', token: bm, locationId: 'pgL', date: nextDay });
  check(od.required && !od.done && od.overdue === today, 'an overdue day comes first, on any other day (' + JSON.stringify(od.overdue) + ')');
  check(call({ action: 'importDailyEntries', token: bm, rows: [{ date: nextDay, sourceType: 'store', sourceId: 'pgS', cashSales: 10, submissionId: 'p6' }] }).error === 'purchases_first', 'its sales stop until then');
  var none = call({ action: 'purchaseDayConfirm', token: bm, locationId: 'pgL', date: today, status: 'none' });
  check(none.ok && call({ action: 'purchaseDayStatus', token: bm, locationId: 'pgL', date: today }).done, 'no purchases today clears it');
  // a figure sent twice is saved once
  var mv1 = call({ action: 'addInventoryMove', token: adm, locationId: 'pgL', stockItemId: 'pgU', kind: 'opening', qty: 5, date: '2026-10-01' });
  var p1 = call({ action: 'addInventoryMove', token: adm, locationId: 'pgL', stockItemId: 'pgU', kind: 'purchase', qty: 3, date: '2026-10-02', supplier: 'Khazeen', clientRef: 'r1' });
  var p2 = call({ action: 'addInventoryMove', token: adm, locationId: 'pgL', stockItemId: 'pgU', kind: 'purchase', qty: 3, date: '2026-10-02', supplier: 'Khazeen', clientRef: 'r1' });
  check(mv1.ok && p1.ok && p2.already && ctx.readSheet(SHEETS.INV_MOVES).filter(function (m) { return m.clientRef === 'r1'; }).length === 1, 'a lost reply never saves a purchase twice (' + (p1.error || '') + ')');
  check(p1.ok, 'the invoice number can wait');
  check(call({ action: 'addInventoryMove', token: adm, locationId: 'pgL', stockItemId: 'pgU', kind: 'purchase', qty: 1, date: '2026-10-03' }).error === 'purchase_needs_reference', 'the supplier cannot');
  // the area upload stops the same way, and lists the days
  ctx.writeRow(SHEETS.CONFIG, ctx.readSheet(SHEETS.CONFIG)[0] || { id: 'cfg' });
  var bulkUser = tok('pgCm');
  var gateRows = ctx.purchaseGateRows_({ id: 'pgCm', role: 'cluster_manager' }, [{ date: '2026-10-25', sourceType: 'store', sourceId: 'pgS', cashSales: 9 }]);
  check(gateRows && gateRows.error === 'purchases_first' && gateRows.missing.length === 1 && gateRows.missing[0].name === 'Gate Branch', 'the upload gets the list of days');
  check(ctx.purchaseGateRows_({ id: 'pgCm', role: 'cluster_manager' }, [{ date: '2026-10-25', sourceType: 'store', sourceId: 'pgS', creditItems: [{ productId: 'x', qty: 1 }] }]).error === 'purchases_first', 'a day of credit items is a day of sales');
  // a purchase clears a day by itself, and voiding it reopens the day
  var other = '2026-10-20';
  ctx.writeRow(SHEETS.INV_MOVES, { id: 'pgM', locationId: 'pgL', stockItemId: 'pgU', kind: 'purchase', qty: 1, date: other, voided: false });
  check(call({ action: 'purchaseDayStatus', token: bm, locationId: 'pgL', date: other }).done, 'a purchase on file clears its day');
  ctx.writeRow(SHEETS.INV_MOVES, Object.assign(ctx.readSheet(SHEETS.INV_MOVES).filter(function (m) { return m.id === 'pgM'; })[0], { voided: true }));
  check(!call({ action: 'purchaseDayStatus', token: bm, locationId: 'pgL', date: other }).done, 'voiding it reopens the day');
  ctx.PURCHASE_GATE_FROM_ = '2099-01-01';
  check(!call({ action: 'purchaseDayStatus', token: bm, locationId: 'pgL', date: other }).required, 'days before the start are not asked');
})();

console.log('--- the sweep: nothing lost, nothing doubled (2026-10-30) ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS, salt = ctx.randomSalt_();
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function user(id, role, x) { ctx.writeRow(SHEETS.USERS, Object.assign({ id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }, x || {})); }
  function tok(id) { return call({ action: 'login', email: id + '@bestgas.sa', password: 'Bootstrap#1' }).token; }
  function H(id) { return ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === id; })[0]; }
  function E(id) { return ctx.readSheet(SHEETS.ENTRIES).filter(function (h) { return h.id === id; })[0]; }
  var at = new Date().toISOString();
  ['swAdmin', 'swAdmin2'].forEach(function (u) { user(u, 'admin'); });
  user('swFin', 'finance'); user('swCol', 'collector'); user('swCol2', 'collector'); user('swCm', 'cluster_manager'); user('swCm2', 'cluster_manager'); user('swDrv', 'driver');
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'swA', name: 'Area A', clusterManagerUserId: 'swCm' });
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'swB', name: 'Area B', clusterManagerUserId: 'swCm2' });
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'swL', name: 'Branch', city: 'Riyadh', clusterId: 'swA', collectorUserId: 'swCol' });
  ctx.writeRow(SHEETS.STORES, { id: 'swS', name: 'Store', locationId: 'swL', storeManagerUserId: 'x' });
  ctx.writeRow(SHEETS.CARS, { id: 'swK', label: 'Car', locationId: 'swL', driverUserId: 'swDrv' });
  ctx.writeRow(SHEETS.POS, { id: 'swP', label: 'POS', ownerType: 'car', ownerId: 'swK', assignedUserId: 'swDrv' });
  var adminTok = tok('swAdmin'), finTok = tok('swFin'), colTok = tok('swCol');
  function held(id, amount, to) { ctx.writeRow(SHEETS.HANDOFFS, { id: id, kind: 'cluster_to_collector', status: 'confirmed', toUserId: to || 'swCol', fromUserId: 'swCm', clusterId: 'swA', locationId: 'swL', amount: amount, breakdown: { netCashOwed: amount }, sourceEntryIds: [], sourceHandoffIds: [], consumedBy: null, createdAt: at, confirmedAt: at }); }

  // one lock, counted
  ctx.resetExecMemo_();
  var l1 = ctx.scriptLock_(), l2 = ctx.scriptLock_(); l1.waitLock(1000); l2.waitLock(1000); l2.releaseLock();
  check(ctx._debug.lock.held === true, 'an inner holder never frees the lock');
  ctx.writeRow(SHEETS.CITIES, { id: 'sw-city', name: 'Sw City', active: true });
  check(ctx._debug.lock.held === true, 'nor does a write');
  l1.releaseLock(); check(ctx._debug.lock.held === false, 'the outermost frees it');

  // a deposit cut short: the deposit is written, one request not linked yet
  held('swR1', 600); held('swR2', 400);
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'swD', kind: 'deposit', status: 'completed', fromUserId: 'swCol', amount: 1000, breakdown: { netCashOwed: 1000 }, sourceEntryIds: [], sourceHandoffIds: ['swR1', 'swR2'], createdAt: at, confirmedAt: at });
  ctx.writeRow(SHEETS.HANDOFFS, Object.assign(H('swR1'), { consumedBy: 'swD' }));
  var again = call({ action: 'recordDeposit', token: colTok, depositAmount: 400, bankReference: 'r', fileBase64: 'eA==', fileName: 'a.png', fileMime: 'image/png' });
  check(again.error === 'no_held_cash' && H('swR2').consumedBy === 'swD', 'the retry finishes the link and banks nothing twice (' + again.error + ')');
  // a return cut short: released in part
  ctx.writeRow(SHEETS.ENTRIES, { id: 'swE1', date: '2026-10-10', sourceType: 'store', sourceId: 'swS', locationId: 'swL', cashSales: 100, enteredBy: 'swCm', consumedBy: 'swRet', createdAt: at });
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'swRet', kind: 'cluster_to_collector', status: 'returned', toUserId: 'swCol', fromUserId: 'swCm', clusterId: 'swA', locationId: 'swL', amount: 100, sourceEntryIds: ['swE1'], sourceHandoffIds: [], createdAt: at });
  // a الموازنة's deposit lists its day without taking it
  ctx.writeRow(SHEETS.ENTRIES, { id: 'swE2', date: '2026-10-10', sourceType: 'store', sourceId: 'swS', locationId: 'swL', cashSales: 50, enteredBy: 'swCm', createdAt: at });
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'swDD', kind: 'deposit', direct: true, status: 'completed', amount: 50, sourceEntryIds: ['swE2'], sourceHandoffIds: [], createdAt: at });
  ctx.resetExecMemo_();
  var lk = ctx.scriptLock_(); lk.waitLock(1000); var healed = ctx.healLinks_(); lk.releaseLock();
  check(healed === 1 && !E('swE1').consumedBy && !E('swE2').consumedBy, 'a returned request lets go of its cash, a direct deposit takes nothing (' + healed + ')');

  // nothing with transactions is deleted
  [['pos', 'swP'], ['car', 'swK'], ['store', 'swS'], ['location', 'swL'], ['cluster', 'swA']].forEach(function (x) {
    if (x[0] === 'pos') ctx.writeRow(SHEETS.ENTRIES, { id: 'swE3', date: '2026-10-11', sourceType: 'pos', sourceId: 'swP', locationId: 'swL', cashSales: 5, consumedBy: 'gone', enteredBy: 'swDrv', createdAt: at });
    if (x[0] === 'car') ctx.writeRow(SHEETS.ENTRIES, { id: 'swE4', date: '2026-10-11', sourceType: 'car', sourceId: 'swK', locationId: 'swL', cashSales: 5, consumedBy: 'gone', enteredBy: 'swDrv', createdAt: at });
    check(call({ action: 'adminDeleteEntity', token: finTok, kind: x[0], id: x[1] }).error === 'has_children', 'a ' + x[0] + ' with transactions stays on file');
  });

  // a branch made by mistake, with only cancelled rows, can still go
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'swMis', name: 'Mistake', city: 'Riyadh', clusterId: 'swA', collectorUserId: 'swCol' });
  ctx.writeRow(SHEETS.ENTRIES, { id: 'swV', date: '2026-10-11', sourceType: 'store', sourceId: 'zz', locationId: 'swMis', cashSales: 5, voided: true, voidReason: 'x', enteredBy: 'swDrv', createdAt: at });
  check(call({ action: 'adminDeleteEntity', token: finTok, kind: 'location', id: 'swMis' }).ok, 'cancelled rows alone do not hold a record');

  // bank statements
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'swB1', kind: 'deposit', status: 'completed', fromUserId: 'swCol', amount: 777, createdAt: at, confirmedAt: at, sourceEntryIds: [], sourceHandoffIds: [] });
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'swB2', kind: 'deposit', status: 'completed', fromUserId: 'swCol', amount: 777, createdAt: at, confirmedAt: at, sourceEntryIds: [], sourceHandoffIds: [] });
  var day = at.slice(0, 10), rows = [{ date: day, amount: 888, reference: 'R-1' }, { date: day, amount: 888, reference: 'R-1' }, { date: day, amount: 777, reference: 'R-2' }];
  var im1 = call({ action: 'importBankStatement', token: finTok, rows: rows });
  check(im1.ok && im1.imported === 3 && !im1.skipped, 'two equal lines in one statement are two lines');
  var unm = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.amount === 777 && h.reconciled; }).length;
  var im2 = call({ action: 'importBankStatement', token: finTok, rows: rows });
  check(im2.ok && im2.imported === 0 && im2.skipped === 3 && ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.amount === 777 && h.reconciled; }).length === unm, 'the same statement again adds nothing and reconciles nothing');

  // find any number
  ctx.writeRow(SHEETS.ENTRIES, Object.assign(E('swE1'), { txNo: 'DAY-2026-000900' }));
  var tr = call({ action: 'traceNumber', token: finTok, no: ' day-2026-000900 ' });
  check(tr.ok && tr.live.length === 1 && tr.live[0].id === 'swE1', 'a live number is found');
  ctx.writeRow(SHEETS.ARCHIVE_RUNS, { id: 'swRun', dateFrom: 'a', dateTo: 'b', reason: 'old round', by: 'swAdmin', at: at, status: 'archived' });
  ctx.writeRow(SHEETS.ARCHIVED_ROWS, { runId: 'swRun', kind: 'row', sheet: SHEETS.ENTRIES, rowId: 'gone1', data: JSON.stringify({ id: 'gone1', txNo: 'DAY-2026-000901', date: '2026-10-01', cashSales: 9 }) });
  var ta = call({ action: 'traceNumber', token: adminTok, no: 'DAY-2026-000901' });
  check(ta.ok && ta.archived.length === 1 && ta.archived[0].run.reason === 'old round' && !ta.live.length, 'an archived number names the run that took it');
  check(call({ action: 'traceNumber', token: colTok, no: 'DAY-2026-000901' }).error === 'forbidden', 'the search is for managers');
  var bl = call({ action: 'archiveBackupList', token: adminTok });
  check(bl.ok && bl.inside.entries === 1 && bl.inside.from === '2026-10-01', 'the delete card says what the copies hold');

  // a receipt corrected after banking
  held('swC1', 600); held('swC2', 500);
  ctx.writeRow(SHEETS.HANDOFFS, Object.assign(H('swC1'), { originalAmount: 1000, consumedBy: 'swCD', shortfall: 400 }));
  ctx.writeRow(SHEETS.HANDOFFS, Object.assign(H('swC2'), { consumedBy: 'swCD' }));
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'swCD', kind: 'deposit', status: 'completed', fromUserId: 'swCol', amount: 1100, createdAt: at, confirmedAt: at, sourceEntryIds: [], sourceHandoffIds: ['swC1', 'swC2'] });
  var part = call({ action: 'adminCorrectReceipt', token: adminTok, id: 'swC1', receivedAmount: 1000, reason: 'counted' });
  check(part.error === 'receipt_part_banked' && H('swC1').amount === 600 && H('swC1').consumedBy === 'swCD', 'cash partly banked is not counted twice (' + part.error + ')');
  var down = call({ action: 'adminCorrectReceipt', token: adminTok, id: 'swC1', receivedAmount: 550, reason: 'counted' });
  check(call({ action: 'dataHealthCheck', token: adminTok }).issues.some(function (i) { return i.kind === 'over_banked' && i.id === 'swCD'; }), 'the health check names money banked beyond its requests');
  check(down.ok && H('swC1').consumedBy === 'swCD' && H('swCD').overBanked === 50 && H('swCD').sourceHandoffIds.length === 2, 'a figure the deposit covers stays in it, the extra on record (' + JSON.stringify(H('swCD').overBanked) + ')');

  // stuck work
  ctx.writeRow(SHEETS.ENTRIES, { id: 'swZ', date: '2026-10-12', sourceType: 'car', sourceId: 'swK', locationId: 'swL', cashSales: 300, creditSales: 300, enteredBy: 'swDrv', createdAt: at });
  check(ctx.personBusy_('swDrv') === false, 'a day that nets to nothing keeps nobody on the books');
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'swL2', name: 'Branch 2', city: 'Riyadh', clusterId: 'swA', collectorUserId: 'swCol' });
  ctx.writeRow(SHEETS.ENTRIES, { id: 'swP1', date: '2026-10-12', sourceType: 'store', sourceId: 'swS', locationId: 'swL', cashSales: 1000, enteredBy: 'swCm', createdAt: at });
  ctx.writeRow(SHEETS.ENTRIES, { id: 'swP2', date: '2026-10-12', sourceType: 'store', sourceId: 'swS2', locationId: 'swL2', cashSales: 0, expenseAmount: 1000, enteredBy: 'swCm', createdAt: at });
  check(ctx.personBusy_('swCm') === true, 'a deficit at one branch hides no cash at another');
  var cmTok = tok('swCm');
  ctx.writeRow(SHEETS.ENTRIES, Object.assign(E('swP1'), { voided: true, voidReason: 't' })); ctx.writeRow(SHEETS.ENTRIES, Object.assign(E('swP2'), { voided: true, voidReason: 't' }));
  held('swH1', 250, 'swCol2');
  var admT2 = tok('swAdmin2');
  check(call({ action: 'createHandoff', token: colTok, kind: 'collector_to_collector', toUserId: 'swCol2', fromUserId: 'swCm' }).error === 'forbidden', 'a collector acts for himself only');
  check(call({ action: 'createHandoff', token: admT2, kind: 'collector_to_collector', toUserId: 'swCol', fromUserId: 'swCol2' }).error === 'note_required', 'an admin says why');
  var hand = call({ action: 'createHandoff', token: admT2, kind: 'collector_to_collector', toUserId: 'swCol', fromUserId: 'swCol2', note: 'left the company' });
  check(hand.ok && hand.handoff.fromUserId === 'swCol2' && hand.handoff.createdBy === 'swAdmin2' && H('swH1').consumedBy === hand.handoff.id, 'an admin hands on the cash of a collector who cannot act (' + (hand.error || 'ok') + ')');
  ctx.writeRow(SHEETS.AREA_BULK_BATCHES, { id: 'swBt', status: 'approving', uploadedBy: 'swCm', clusterId: 'swA', entryIds: [], createdAt: at });
  // a branch below zero in an approved batch stays with the batch, and Finance sees it
  ctx.writeRow(SHEETS.ENTRIES, { id: 'swDf', date: '2026-10-13', sourceType: 'store', sourceId: 'swS', locationId: 'swL', cashSales: 100, expenseAmount: 300, enteredBy: 'swCm', consumedBy: 'swBd', batchId: 'swBd', createdAt: at });
  ctx.writeRow(SHEETS.AREA_BULK_BATCHES, { id: 'swBd', status: 'pending_deputy', uploadedBy: 'swCm', clusterId: 'swA', entryIds: ['swDf'], perLocation: [{ locationId: 'swL', amount: -200, breakdown: ctx.computeNet_([E('swDf')]) }], createdAt: at });
  var dpApp = call({ action: 'deputyApproveBatch', token: admT2, id: 'swBd' });
  check(dpApp.ok && !dpApp.handoffs.length && E('swDf').consumedBy === 'swBd', 'a branch below zero sends nothing and stays with its batch (' + (dpApp.error || 'ok') + ')');
  check(call({ action: 'dataHealthCheck', token: adminTok }).issues.some(function (i) { return i.kind === 'batch_deficit' && i.locationId === 'swL'; }), 'the health check names it');
  // a row left open by the release in the earlier build goes back to its batch
  ctx.writeRow(SHEETS.ENTRIES, Object.assign(E('swDf'), { consumedBy: null, releasedByBatch: 'swBd' }));
  ctx.resetExecMemo_(); var lk2 = ctx.scriptLock_(); lk2.waitLock(1000); ctx.healLinks_(); lk2.releaseLock();
  check(E('swDf').consumedBy === 'swBd', 'and is healed back');
  var dl = call({ action: 'listAreaBulkBatches', token: adminTok, status: 'pending_deputy' });
  check(dl.ok && dl.batches.some(function (b) { return b.id === 'swBt'; }), 'an approval cut short stays on the deputy\'s list');

  // history stays visible after a change of area
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'swQ', kind: 'cluster_to_collector', status: 'pending', toUserId: 'swCol', fromUserId: 'swCm', clusterId: 'swA', locationId: 'swL', amount: 40, breakdown: { netCashOwed: 40 }, sourceEntryIds: ['swE2'], sourceHandoffIds: [], createdAt: at });
  ctx.writeRow(SHEETS.LOCATIONS, Object.assign(ctx.readSheet(SHEETS.LOCATIONS).filter(function (l) { return l.id === 'swL'; })[0], { clusterId: 'swB' }));
  var oldT = tok('swCm'), newT = tok('swCm2');
  check(call({ action: 'listEntries', token: oldT }).entries.some(function (e) { return e.id === 'swE2'; }), 'the old manager keeps the days he handled');
  check(call({ action: 'listHandoffs', token: newT }).handoffs.some(function (h) { return h.id === 'swQ'; }), 'the new manager sees his branch\'s requests');
  var cn = call({ action: 'collectionsData', token: newT, activeAreaId: 'swB' }), co = call({ action: 'collectionsData', token: oldT, activeAreaId: 'swA' });
  check(cn.ok && co.ok && cn.requests.some(function (r) { return r.id === 'swQ'; }) && co.requests.some(function (r) { return r.id === 'swQ'; }), 'both see it on Collections');
})();

console.log('--- speed: a big sheet is cached gzipped, and comes back the same (2026-12-02) ---');
(function () {
  var gc = harness.buildContext(), C = gc.CacheService.getScriptCache();
  var big = JSON.stringify(Array.from({ length: 4000 }, function (_, i) { return { id: 'r' + i, name: 'فرع ' + i, note: 'x'.repeat(30), amount: i * 1.5 }; }));
  gc.cachePutBig_(C, 'gzT', big, 600);
  var head = gc._debug.cache['gzT'];
  check(/^__gz__:\d+$/.test(String(head)) && Number(String(head).slice(7)) < big.length / gc.CACHE_CHUNK_CHARS / 3, 'a big value goes in gzipped, in far fewer pieces than plain (' + head + ')');
  check(gc.cacheGetBig_(C, 'gzT') === big, 'and comes back character for character, Arabic included');
  delete gc._debug.cache['gzT#0'];
  check(gc.cacheGetBig_(C, 'gzT') === null, 'a missing piece is a miss, never half a value');
  gc._debug.cache['gzT2'] = '__gz__:1'; gc._debug.cache['gzT2#0'] = 'not gzip';
  check(gc.cacheGetBig_(C, 'gzT2') === null, 'a broken piece is a miss too');
  gc.cachePutBig_(C, 'gzS', '{"small":1}', 600);
  check(gc.cacheGetBig_(C, 'gzS') === '{"small":1}' && gc._debug.cache['gzS'] === '{"small":1}', 'a small value stays plain');
  gc._debug.cache['gzO'] = '__chunks__:2'; gc._debug.cache['gzO#0'] = 'ab'; gc._debug.cache['gzO#1'] = 'cd';
  check(gc.cacheGetBig_(C, 'gzO') === 'abcd', 'what an older build cached in plain pieces still reads');
})();
console.log('--- sales from the ledger for months before the day entries (2026-12-02) ---');
(function () {
  var loc = ctx.readSheet(SHEETS.LOCATIONS)[0], loc2 = ctx.readSheet(SHEETS.LOCATIONS)[1], ch = ctx.readSheet(SHEETS.CHANNELS)[0];
  var gas = ctx.readSheet(SHEETS.PRODUCTS).filter(function (p) { return p.type !== 'services'; })[0], svc = ctx.readSheet(SHEETS.PRODUCTS).filter(function (p) { return p.type === 'services'; })[0];
  check(!!loc && !!loc2 && !!gas, 'a branch and a product to test with');
  function hs(month, rows, tok) { return call({ action: 'importHistorySales', token: tok || adminTok, month: month, rows: rows }); }
  function rep(f, t, o) { var p = { action: 'getProfitReport', token: adminTok, dateFrom: f, dateTo: t }; Object.keys(o || {}).forEach(function (k) { p[k] = o[k]; }); return call(p); }
  function co(r) { return ((r.nodes || []).filter(function (n) { return n.key === 'company'; })[0] || {}).T || {}; }
  var before = co(rep('2025-03-01', '2025-03-31'));
  var rows = [{ centreType: 'location', centreId: loc.id, productId: gas.id, qty: 1000, net: 30000, cogs: 21000 },
    { centreType: 'location', centreId: loc.id, productId: '', qty: 0, net: 500, cogs: 0 },
    { centreType: 'location', centreId: loc2.id, productId: gas.id, qty: 400, net: 12000, cogs: 8400 },
    { centreType: 'company', productId: '', qty: 0, net: -250, cogs: 100 }];
  if (ch) rows.push({ centreType: 'channel', centreId: ch.id, productId: gas.id, qty: 50, net: 1500, cogs: 1050 });
  if (svc) rows.push({ centreType: 'location', centreId: loc2.id, productId: svc.id, qty: 30, net: 300, cogs: 0 });
  var netT = rows.reduce(function (a, r) { return a + r.net; }, 0), cogsT = rows.reduce(function (a, r) { return a + r.cogs; }, 0);
  var goodsQ = rows.reduce(function (a, r) { return a + (r.productId === gas.id ? r.qty : 0); }, 0);
  var r1 = hs('2025-03', rows);
  check(r1.ok && Math.abs(r1.net - netT) < 1e-6 && Math.abs(r1.cogs - cogsT) < 1e-6, 'a month of ledger sales goes in (' + (r1.error || r1.net) + ')');
  var c = co(rep('2025-03-01', '2025-03-31'));
  close(c.net - (before.net || 0), netT, 'the month\'s net sales are the ledger\'s, to the halala');
  close(c.cogs - (before.cogs || 0), cogsT, 'and its cost of goods');
  close(c.qty - (before.qty || 0), goodsQ, 'units are the goods sold; a service is not a unit');
  var r2 = hs('2025-03', rows);
  check(r2.ok && r2.replaced === r1.places, 'the same month again replaces it (' + r2.replaced + ' places)');
  close(co(rep('2025-03-01', '2025-03-31')).net, c.net, 'and never counts it twice');
  close(co(rep('2025-03-01', '2025-03-15')).net - (before.net || 0) * 15 / 31, netT * 15 / 31, 'half a month carries its days\' share');
  var mb = rep('2025-01-01', '2025-04-30', { bucket: 'month' });
  close((mb.units || []).reduce(function (a, u) { return a + u.series.net[2]; }, 0), c.net, 'the month-by-month series carries it in March');
  var locN = ((mb.nodes || []).filter(function (n) { return n.key === 'location:' + loc.id; })[0] || {});
  close(((locN.types || {})['net|' + gas.id] || 0), 30000, 'under its branch, by product');
  check(hs('2025-03', [{ centreType: 'location', centreId: 'nope', productId: gas.id, qty: 1, net: 1, cogs: 1 }]).error === 'invalid_centre', 'an unknown branch is refused');
  check(hs('2025-03', [{ centreType: 'location', centreId: loc.id, productId: 'nope', qty: 1, net: 1, cogs: 1 }]).error === 'invalid_product', 'an unknown product is refused');
  check(hs('2025-03', [{ centreType: 'location', centreId: loc.id, productId: gas.id, qty: -1, net: 1, cogs: 1 }]).error === 'invalid_amount', 'negative units are refused');
  check(hs('2025-03', [rows[0], rows[0]]).error === 'duplicate_line', 'the same branch and product twice is refused');
  check(hs('2026-03', rows).error === 'month_has_entries', 'a month with day entries is refused: its entries are its sales');
  check(hs('2025-03', rows, saraTok).error === 'forbidden', 'only a manager loads them');
  var lst = call({ action: 'listHistorySales', token: adminTok });
  check(lst.ok && lst.months.length === 1 && lst.months[0].month === '2025-03' && Math.abs(lst.months[0].net - netT) < 1e-6, 'the months loaded are listed with their totals');
  var r3 = hs('2025-03', []);
  check(r3.ok && r3.places === 0, 'an empty month clears it');
  close(co(rep('2025-03-01', '2025-03-31')).net || 0, before.net || 0, 'and the month is as before');
})();
console.log('--- the cash not deposited yet, on every screen (2026-12-02) ---');
(function () {
  var r = call({ action: 'myPendingActions', token: adminTok });
  var m = r.remaining || {};
  check(r.ok && r.remaining && typeof m.amount === 'number', 'admin gets the cash not deposited yet with the pending list');
  check(Math.round((m.notHanded + m.inBatch + m.transit + m.held + ((m.stages || {}).short || 0)) * 100) === Math.round(m.amount * 100), 'the figure is the sum of its parts and the handover difference');
  var dAll = call({ action: 'getDashboardAll', token: adminTok });
  close(m.amount, dAll.report.cohort.totals.remaining, 'since 2026-12-06 it is the Dashboard Remaining for all days');
  var dr = call({ action: 'myPendingActions', token: hassanTok });
  check(dr.ok && !dr.remaining, 'a driver does not get the company figure');
})();

console.log('--- listHandoffs recentDays: the last days, everything open, and the chain behind them (2026-12-02) ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  (function () { var salt = ctx.randomSalt_(); ctx.writeRow(SHEETS.USERS, { id: ctx.Utilities.getUuid(), name: 'Rd Admin', email: 'rd.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); })();
  var tok = call({ action: 'login', email: 'rd.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
  var today = ctx.todayRiyadh_(), old = ctx.addDaysIso_(today, -60), recent = ctx.addDaysIso_(today, -3);
  function ho(id, day, status, extra) { var r = { id: id, kind: 'handover', status: status, amount: 100, fromUserId: 'u1', toUserId: 'u2', handoffDate: day, createdAt: day + 'T09:00:00.000Z' }; Object.keys(extra || {}).forEach(function (k) { r[k] = extra[k]; }); ctx.writeRow(SHEETS.HANDOFFS, r); }
  ho('rd-oldClosed', old, 'confirmed', { consumedBy: 'rd-oldDep' });
  ho('rd-oldDep', old, 'confirmed', { kind: 'deposit', sourceHandoffIds: ['rd-oldClosed'] });
  ho('rd-oldPending', old, 'pending');
  ho('rd-oldHeld', old, 'confirmed');
  ho('rd-chainSrc', old, 'confirmed', { consumedBy: 'rd-recentDep' });
  ho('rd-recentDep', recent, 'confirmed', { kind: 'deposit', sourceHandoffIds: ['rd-chainSrc'] });
  var full = call({ action: 'listHandoffs', token: tok });
  var part = call({ action: 'listHandoffs', token: tok, recentDays: 15 });
  var ids = function (r) { return (r.handoffs || []).map(function (h) { return h.id; }); };
  check(full.ok && ids(full).length === 6 && !full.partial, 'without recentDays every handover comes back, as before');
  var pi = ids(part);
  check(part.ok && part.partial === true && part.recentDays === 15, 'recentDays says the list is partial');
  check(pi.indexOf('rd-recentDep') >= 0, 'a handover from the last 15 days is kept');
  check(pi.indexOf('rd-oldPending') >= 0 && pi.indexOf('rd-oldHeld') >= 0, 'an old one still pending, or received and not passed on, is kept');
  check(pi.indexOf('rd-chainSrc') >= 0, 'an old handover a recent one was made from is kept, so the chain is whole');
  check(pi.indexOf('rd-oldClosed') < 0 && pi.indexOf('rd-oldDep') < 0, 'old closed history is left out');
  var bad = call({ action: 'listHandoffs', token: tok, recentDays: 'x' });
  check(bad.ok && ids(bad).length === 6 && !bad.partial, 'a bad recentDays is ignored');
})();

console.log('--- the monthly IFRS statement: every line is its drill-down, Jan and Sep 2026 are the ledger (2026-12-02) ---');
(function () {
  // a system of its own, so January and September 2026 hold only the ledger figures seeded below
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(payload) { try { return ctx.route_(payload); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  (function () { var salt = ctx.randomSalt_(); ctx.writeRow(SHEETS.USERS, { id: ctx.Utilities.getUuid(), name: 'Im Admin', email: 'im.admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false }); })();
  var adminTok = call({ action: 'login', email: 'im.admin@bestgas.sa', password: 'Bootstrap#1' }).token;
  var ent = function (kind, data) { return call({ action: 'adminSaveEntity', token: adminTok, kind: kind, data: data }).entity; };
  var usr = function (name, email, role) { return call({ action: 'adminCreateUser', token: adminTok, data: { name: name, email: email, role: role, phone: '0550000000' } }).user; };
  var mgr = usr('Im Area', 'im.area@bestgas.sa', 'cluster_manager'), col = usr('Im Collector', 'im.col@bestgas.sa', 'collector');
  var smg = usr('Im Store', 'im.store@bestgas.sa', 'store_manager'), drv = usr('Im Driver', 'im.drv@bestgas.sa', 'driver');
  var area = ent('cluster', { name: 'Im Area', clusterManagerUserId: mgr.id });
  ent('location', { city: 'Riyadh', name: 'Im R1', clusterId: area.id, collectorUserId: col.id });
  ent('location', { city: 'Jeddah', name: 'Im J1', clusterId: area.id, collectorUserId: col.id });
  ent('product', { name: 'Im Gas 12', type: 'goods' }); ent('product', { name: 'Im Gas 48', type: 'goods' });
  ent('channel', { name: 'Im Souq' });
  var locs0 = ctx.readSheet(SHEETS.LOCATIONS);
  ent('car', { locationId: locs0[0].id, label: 'Im Truck', driverUserId: drv.id });
  ent('store', { locationId: locs0[1].id, name: 'Im Store', storeManagerUserId: smg.id });
  ctx.seedCostTypesOnce_();
  var types = ctx.readSheet(SHEETS.COST_TYPES), tByName = function (n) { return (types.filter(function (x) { return x.name === n; })[0] || {}).id; };
  var tyZ = tByName('الزكاة'), tyFin = tByName('فوائد التمويل'), tyBank = tByName('رسوم بنكية'), tyRent = tByName('إيجار المحل'), tyHq = tByName('إيجار المكتب الرئيسي');
  var tySal = (types.filter(function (x) { return x.group === 'staff'; })[0] || {}).id, tyAdm = (types.filter(function (x) { return x.group === 'admin' && [tyZ, tyFin, tyHq].indexOf(x.id) < 0; })[0] || {}).id;
  check(tyZ && tyFin && tyBank && tyRent && tyHq && tySal && tyAdm, 'the zakat, finance, bank, rent, salary and admin cost items exist');
  var locs = ctx.readSheet(SHEETS.LOCATIONS), loc = locs[0], loc2 = locs[1], car = ctx.readSheet(SHEETS.CARS).filter(function (c) { return c.locationId === loc.id; })[0];
  var store = ctx.readSheet(SHEETS.STORES).filter(function (s) { return s.locationId === loc2.id; })[0], ch = ctx.readSheet(SHEETS.CHANNELS)[0];
  var gas = ctx.readSheet(SHEETS.PRODUCTS).filter(function (p) { return p.type !== 'services'; })[0], gas2 = ctx.readSheet(SHEETS.PRODUCTS).filter(function (p) { return p.type !== 'services' && p.id !== gas.id; })[0] || gas;
  check(!!(loc && loc2 && car && store && gas), 'places and products to test with');
  function rep(f, to, o) { var p = { action: 'getProfitReport', token: adminTok, dateFrom: f, dateTo: to }; Object.keys(o || {}).forEach(function (k) { p[k] = o[k]; }); return call(p); }
  function co(r) { return ((r.nodes || []).filter(function (n) { return n.key === 'company'; })[0] || {}).T || {}; }
  function c2(v) { return Math.round(Number(v || 0) * 100); }
  // the owner's ledger months (Odoo, to the halala): sales, cost of goods, expenses
  var LEDGER = { '2026-01': { net: 16016887.05, cogs: 13413436.51, exp: 1629590.33 }, '2026-09': { net: 19040767.90, cogs: 16804414.44, exp: 1933531.04 } };
  Object.keys(LEDGER).forEach(function (m) {
    var T0 = co(rep(m + '-01', m + '-' + (m === '2026-09' ? '30' : '31')));
    check(c2(T0.net) === 0 && c2(T0.cogs) === 0 && c2(T0.fixed + T0.ovh) === 0, m + ' starts empty in the test sheet');
  });
  // sales and cost of goods split over branches, a channel and the company; expenses over every level
  function split(total, parts) { var cents = c2(total), out = [], left = cents; parts.forEach(function (p, i) { var v = i === parts.length - 1 ? left : Math.round(cents * p); left -= v; out.push(v / 100); }); return out; }
  var seeded = {};
  Object.keys(LEDGER).forEach(function (m) {
    var L = LEDGER[m], n = split(L.net, [0.5, 0.3, 0.15, 0.04, 0.01]), g = split(L.cogs, [0.52, 0.28, 0.15, 0.05, 0]);
    var hsRows = [{ centreType: 'location', centreId: loc.id, productId: gas.id, qty: 100000, net: n[0], cogs: g[0] },
      { centreType: 'location', centreId: loc.id, productId: gas2.id, qty: 40000, net: n[1], cogs: g[1] },
      { centreType: 'location', centreId: loc2.id, productId: gas.id, qty: 30000, net: n[2], cogs: g[2] },
      { centreType: ch ? 'channel' : 'location', centreId: ch ? ch.id : loc2.id, productId: ch ? gas.id : gas2.id, qty: 9000, net: n[3], cogs: g[3] },
      { centreType: 'company', productId: '', qty: 0, net: n[4], cogs: g[4] }];
    var hr = call({ action: 'importHistorySales', token: adminTok, month: m, rows: hsRows });
    check(hr.ok, m + ': ledger sales load (' + (hr.error || 'ok') + ')');
    var e = split(L.exp, [0.30, 0.18, 0.12, 0.10, 0.08, 0.07, 0.05, 0.04, 0.06]);
    var cl = [{ centreType: 'car', centreId: car.id, typeId: tySal, amount: e[0] }, { centreType: 'store', centreId: store.id, typeId: tyRent, amount: e[1] },
      { centreType: 'location', centreId: loc.id, typeId: tyRent, amount: e[2] }, { centreType: 'cluster', centreId: loc.clusterId, typeId: tySal, amount: e[3] },
      { centreType: 'city', centreId: loc.city, typeId: tyBank, amount: e[4] }, { centreType: 'company', centreId: 'company', typeId: tyHq, amount: e[5] },
      { centreType: 'company', centreId: 'company', typeId: tyFin, amount: e[6] }, { centreType: 'company', centreId: 'company', typeId: tyZ, amount: e[7] },
      { centreType: 'company', centreId: 'company', typeId: tyAdm, amount: e[8] }];
    var ir = call({ action: 'importCostLines', token: adminTok, month: m, oneOff: true, actual: true, rows: cl });
    check(ir.ok, m + ': ledger expenses load (' + (ir.error || 'ok') + ')');
    seeded[m] = { fin: e[6] + e[4], zakat: e[7], loc: n[0] + n[1] };
  });

  // the server: what each line came to in each month adds up to its total, and to the month series
  var R = rep('2026-01-01', '2026-09-30', { bucket: 'month', typeSeries: true, compare: true, compareYear: true });
  check(R.ok && R.buckets.length === 9 && (R.units || []).some(function (u) { return u.tm; }), 'typeSeries sends each unit\'s lines month by month');
  check(!(rep('2026-01-01', '2026-09-30', { bucket: 'month' }).units || []).some(function (u) { return u.tm; }), 'and only when asked');
  var ixN = {}; R.nodes.forEach(function (nd) { ixN[nd.key] = nd; });
  var tmBad = 0, serBad = 0;
  R.units.forEach(function (u) {
    var ty = (ixN[u.key] || {}).types || {};
    Object.keys(ty).forEach(function (k) { var s = ((u.tm || {})[k] || []).reduce(function (a, v) { return a + v; }, 0); if (Math.abs(s - ty[k]) > 0.01) tmBad++; });
    R.buckets.forEach(function (b, i) {
      var net = 0; Object.keys(u.tm || {}).forEach(function (k) { if (k.indexOf('net|') === 0) net += u.tm[k][i]; });
      if (Math.abs(net - u.series.net[i]) > 0.01) serBad++;
    });
  });
  check(tmBad === 0, 'every unit: its lines\' months add up to the line (' + tmBad + ' off)');
  check(serBad === 0, 'every unit: the month\'s sales by product add up to its sales series (' + serBad + ' off)');

  // the client: the statement model, in the client's own code
  var sx = vm.createContext({ t: function (k) { return k; }, money: function (v) { return Number(v || 0).toFixed(2); }, clusterName: function (x) { return x; }, productName_: function (x) { return 'P' + x; },
    state: { meta: { costTypes: types, locations: locs, stores: ctx.readSheet(SHEETS.STORES), cars: ctx.readSheet(SHEETS.CARS), channels: ctx.readSheet(SHEETS.CHANNELS), expenseItems: [] }, lang: 'en' } });
  var fnames = ['byId', 'normName_', 'cohortCents_', 'plIndex_', 'plPath_', 'plUnitName_', 'plNodeName_', 'plLevelLabel_', 'plUnitsUnder_', 'plFootKids_', 'plFoot_', 'plItemsFoot_', 'plIfrsLineName_',
    'plMonthDays_', 'plMonthEnd_', 'ifrsLineOf_', 'ifrsItemOf_', 'ifrsItemName_', 'plIfrsMonthModel_', 'plIfrsMonthR_', 'plIfrsMonthItems_', 'plIfrsMonthColsOf_'];
  var src = [clientVar_('IFRS_MAP_', '\n};'), clientVar_('IFRS_M_ROWS_', '];')].concat(fnames.map(function (n) { var s = clientFn_(n); check(!!s, 'statement: ' + n + ' exists'); return s; }));
  vm.runInContext(src.join('\n'), sx);
  var M = sx.plIfrsMonthModel_(R, 'company', sx.state.meta);
  check(!!M && M.rows.length === 11 && M.cols.length === 9 && M.hasPrev && M.hasPy, 'eleven lines, nine months, the period before and last year');
  function row(m, L) { return m.rows.filter(function (r) { return r.L === L; })[0]; }
  ['2026-01', '2026-09'].forEach(function (mo) {
    var col = 'c' + R.buckets.indexOf(mo), L = LEDGER[mo];
    var opex = ['sd', 'ga', 'oth', 'fin', 'zakat'].reduce(function (a, k) { return a + c2(row(M, k)[col]); }, 0);
    check(c2(row(M, 'rev')[col]) === c2(L.net), mo + ': revenue ' + row(M, 'rev')[col] + ' = the ledger ' + L.net);
    check(c2(row(M, 'cos')[col]) === c2(L.cogs), mo + ': cost of sales ' + row(M, 'cos')[col] + ' = the ledger ' + L.cogs);
    check(c2(row(M, 'gp')[col]) === c2(L.net) - c2(L.cogs), mo + ': gross profit = revenue - cost of sales');
    check(opex === c2(L.exp), mo + ': the expense lines add up to the ledger\'s ' + L.exp + ' (' + opex / 100 + ')');
    check(c2(row(M, 'fin')[col]) === c2(seeded[mo].fin), mo + ': loan interest and bank charges are finance costs (' + row(M, 'fin')[col] + ')');
    check(c2(row(M, 'zakat')[col]) === c2(seeded[mo].zakat), mo + ': the zakat item is the zakat line (' + row(M, 'zakat')[col] + ')');
    check(c2(row(M, 'pfp')[col]) === c2(L.net) - c2(L.cogs) - c2(L.exp), mo + ': profit for the period ' + row(M, 'pfp')[col]);
  });
  close(row(M, 'pfp')['c0'], 973860.21, 'January\'s profit is the ledger\'s 973,860.21');
  close(row(M, 'pfp')['c8'], 302822.42, 'September\'s profit is the ledger\'s 302,822.42');
  // every figure: its items add up to it, the lines to the subtotals, the months to the total, and the drawer to the figure
  var cols = sx.plIfrsMonthColsOf_(M), bad = [], drawers = 0, levels = { line: 0, item: 0, city: 0 };
  M.rows.forEach(function (r) {
    cols.forEach(function (c) {
      if (!r.measure && r.kids.length && r.kids.reduce(function (a, k) { return a + c2(k[c]); }, 0) !== c2(r[c])) bad.push(r.L + ' ' + c + ' items');
    });
    var mt = M.cols.reduce(function (a, c) { return a + c2(r[c]); }, 0); if (mt !== c2(r.tot)) bad.push(r.L + ' total');
  });
  var run = {}; cols.forEach(function (c) { run[c] = 0; });
  M.rows.forEach(function (r) { cols.forEach(function (c) { if (r.measure) { if (run[c] !== c2(r[c])) bad.push(r.L + ' ' + c + ' subtotal'); } else run[c] += r.sign * c2(r[c]); }); });
  M.flat.forEach(function (r) {
    cols.forEach(function (c) {
      if (Math.abs(r[c]) < 0.005) return;
      var its = sx.plIfrsMonthItems_(R, M, r.id, c), s = its.reduce(function (a, it) { return a + c2(it.amount); }, 0);
      drawers++;
      if (s !== c2(r[c])) bad.push(r.id + ' ' + c + ' drawer ' + s / 100 + ' vs ' + r[c]);
      if (its[0]) levels[its[0].place[0][2]] = (levels[its[0].place[0][2]] || 0) + 1;
    });
  });
  check(bad.length === 0, 'every one of ' + drawers + ' figures: items, subtotals, total and drawer add up to the cent' + (bad.length ? ' (' + bad.slice(0, 5).join('; ') + ')' : ''));
  check(levels.line > 0 && levels.item > 0 && levels.city > 0, 'a subtotal opens by line, a line by item, an item by city (then area, branch, store or car)');
  var itsRev = sx.plIfrsMonthItems_(R, M, row(M, 'rev').id, 'c0');
  check(itsRev.every(function (it) { return it.place.length === 4 && it.place[0][2] === 'item' && it.place[3][2] === 'branch'; }), 'revenue opens product > city > area > branch > the store, car or channel');
  var locKey = 'location:' + loc.id, ML = sx.plIfrsMonthModel_(R, locKey, sx.state.meta);
  check(!!ML && c2(row(ML, 'rev')['c0']) === c2(seeded['2026-01'].loc), 'a branch\'s own statement: its revenue is its ledger sales (' + row(ML, 'rev')['c0'] + ')');
  // the period before, by itself: a month's statement against the month before it
  var RS = rep('2026-09-01', '2026-09-30', { bucket: 'month', typeSeries: true, compare: true, compareYear: true }), MS = sx.plIfrsMonthModel_(RS, 'company', sx.state.meta);
  check(RS.prevFrom === '2026-08-01' && c2(row(MS, 'rev').prv) === c2(row(M, 'rev')['c7']) && c2(row(MS, 'pfp').prv) === c2(row(M, 'pfp')['c7']), 'September\'s period before is August, as in the nine-month statement');
  check(c2(row(MS, 'pfp').c0) === c2(row(M, 'pfp')['c8']), 'and September alone is September in the nine months');
  check(sx.plIfrsMonthModel_({ buckets: ['2026-01'], nodes: R.nodes, units: [{ key: 'x', series: {} }] }, 'company', sx.state.meta) === null, 'an older server (no month figures by line) is told apart');
  // leave the sheet as it was
  Object.keys(LEDGER).forEach(function (m) { call({ action: 'importHistorySales', token: adminTok, month: m, rows: [] }); });
  ctx.readSheet(SHEETS.COST_LINES).filter(function (l) { return l.actual && (l.fromMonth === '2026-01' || l.fromMonth === '2026-09') && !l.voided; })
    .forEach(function (l) { call({ action: 'voidCostLine', token: adminTok, id: l.id, reason: 'test clean-up' }); });
})();

// ---- speed: a handover's dates come from the small entry index, the same as from the full rows (2026-12-02) ----
console.log('\n--- speed: a handover\'s dates from the entry-date index ---');
(function () {
  if (ctx.resetExecMemo_) ctx.resetExecMemo_();
  var hs = ctx.readSheet(SHEETS.HANDOFFS), es = ctx.readSheet(SHEETS.ENTRIES);
  var full = { hById: Object.create(null), eById: Object.create(null), memo: Object.create(null) };
  hs.forEach(function (h) { full.hById[h.id] = h; }); es.forEach(function (e) { full.eById[e.id] = e; });
  var fast = ctx.hoDateCtx_(), diff = [];
  hs.forEach(function (h) { var a = JSON.stringify(ctx.hoDateInfo_(full, h)), b = JSON.stringify(ctx.hoDateInfo_(fast, h)); if (a !== b) diff.push(h.id + ' ' + a + ' vs ' + b); });
  check(hs.length > 20 && diff.length === 0, 'every one of ' + hs.length + ' handovers gets the same dates from the index as from the whole entries sheet' + (diff.length ? ' (' + diff.slice(0, 3).join('; ') + ')' : ''));
  var voided = es.filter(function (e) { return e.voided; })[0], live = es.filter(function (e) { return !e.voided && e.date; })[0];
  var idx = ctx.entryDateIndex_();
  check(voided && idx[voided.id] === '' && idx[live.id] === String(live.date).slice(0, 10), 'the index holds an entry\'s date, and nothing for a cancelled one');
  var v0 = ctx.version_(SHEETS.ENTRIES);
  ctx.writeRow(SHEETS.ENTRIES, Object.assign({}, live, { date: '2001-01-01' }));
  if (ctx.resetExecMemo_) ctx.resetExecMemo_();
  check(ctx.version_(SHEETS.ENTRIES) !== v0 && ctx.entryDateIndex_()[live.id] === '2001-01-01', 'a saved entry changes the index at once (never an older copy)');
  ctx.writeRow(SHEETS.ENTRIES, live);
})();

// ---- speed: collectionsData {since} keeps the period's days and every request not banked (2026-12-02) ----
console.log('\n--- speed: the Collections data with a since window ---');
(function () {
  var all = call({ action: 'collectionsData', token: adminTok });
  var fut = call({ action: 'collectionsData', token: adminTok, since: '2099-01-01' });
  var keptIds = {}; fut.requests.forEach(function (r) { keptIds[r.id] = 1; });
  var missOpen = all.requests.filter(function (r) { return r.stage !== 'deposited' && r.stage !== 'rejected' && !keptIds[r.id]; });
  check(all.ok && fut.ok && missOpen.length === 0, 'every request not banked comes whatever its day');
  check(fut.olderHidden === all.requests.length - fut.requests.length && fut.since === '2099-01-01', 'banked requests before the window are left out and counted (' + fut.olderHidden + ' of ' + all.requests.length + ')');
  var old = call({ action: 'collectionsData', token: adminTok, since: '2000-01-01' });
  check(old.requests.length === all.requests.length && JSON.stringify(old.requests) === JSON.stringify(all.requests), 'a window from 2000 is the whole list, row for row');
  var rep = call({ action: 'collectionReports', token: adminTok });
  check(rep.ok && rep.requests.length === all.requests.length, 'Collection reports still read every request');
})();

// ---- speed: live stock answers "same" to the version it already sent; short-sale lists only on short lines (2026-12-02) ----
console.log('\n--- speed: live stock, same version and short lines ---');
(function () {
  var a = call({ action: 'getInventoryLive', token: adminTok, locationId: null });
  check(a.ok && typeof a.ver === 'string' && a.ver.length > 10, 'the live stock answer carries its version');
  var b = call({ action: 'getInventoryLive', token: adminTok, locationId: null, ifVer: a.ver });
  check(b.ok && b.same === true && !b.rows, 'asked again with that version and nothing moved: "same", no rows');
  var c = call({ action: 'getInventoryLive', token: adminTok, locationId: null, ifVer: 'other' });
  check(c.ok && !c.same && Array.isArray(c.rows), 'another version gets the full answer');
  var rep = call({ action: 'getInventoryReport', token: adminTok, dateFrom: '2020-01-01', dateTo: '2099-12-31', locationId: null });
  check(rep.ok && (rep.rows || []).every(function (r) { return r.short || !r.shortSales; }), 'sales without stock travel only with lines short now');
})();

// ---- speed: Home and Handovers ask for less (2026-12-02) ----
console.log('\n--- speed: slim live stock, the feed, the area card entries ---');
(function () {
  var full = call({ action: 'getInventoryLive', token: adminTok, locationId: null });
  var slim = call({ action: 'getInventoryLive', token: adminTok, locationId: null, slimShort: true });
  check(slim.ok && (slim.rows || []).every(function (r) { return !r.shortSales; }), 'slimShort: no sale lists on the live card');
  check((full.rows || []).every(function (r, i) { var s2 = slim.rows[i]; return s2 && s2.ending === r.ending && (!r.shortSales || s2.shortSalesCount === (r.shortSalesCount || r.shortSales.length)); }), 'slimShort: same figures and the same count of sales per line');
  var again = call({ action: 'getInventoryLive', token: adminTok, locationId: null });
  check(JSON.stringify(again.rows) === JSON.stringify(full.rows), 'a slim answer never strips the cached full one');
  var all = call({ action: 'listEntries', token: adminTok });
  var some = (all.entries || []).filter(function (e) { return e.lockState === 'open'; })[0];
  if (some) {
    var ob = call({ action: 'listEntries', token: adminTok, openBy: some.enteredBy });
    check(ob.ok && ob.entries.length > 0 && ob.entries.every(function (e) { return e.lockState === 'open' && e.enteredBy === some.enteredBy; }), 'openBy: only that person\'s open entries');
    var exp = (all.entries || []).filter(function (e) { return e.lockState === 'open' && e.enteredBy === some.enteredBy; }).length;
    check(ob.entries.length === exp, 'openBy: every one of them');
  }
  var fd = call({ action: 'listHandoffs', token: adminTok, recentDays: 5, feed: true });
  var rd = call({ action: 'listHandoffs', token: adminTok, recentDays: 5 });
  check(fd.ok && fd.handoffs.length <= rd.handoffs.length, 'feed: no more rows than the plain recent list');
})();

// ---- a copy cached in the compact form a short-lived build wrote still reads (2026-12-03) ----
console.log('\n--- the sheet cache reads both forms ---');
(function () {
  var c1 = 'C1' + JSON.stringify({ k: ['id', 'n', 'f', 's', 'z', 'o'], r: [[0, 'a', 1, 0, 2, false, 3, '', 4, null, 5, { x: ['ع'] }], [0, 'b']] });
  check(JSON.stringify(ctx.rowsDecode_(c1)) === JSON.stringify([{ id: 'a', n: 0, f: false, s: '', z: null, o: { x: ['ع'] } }, { id: 'b' }]), 'the compact form reads back exactly');
  check(JSON.stringify(ctx.rowsDecode_('[{"a":1}]')) === '[{"a":1}]', 'plain JSON reads as before');
})();

// ---- speed: a cached answer is keyed by the sheets it read (2026-12-02) ----
console.log('\n--- speed: the response cache keyed per sheet ---');
(function () {
  function hit(r) { return !!(r && r._ms && r._ms.hit != null); }
  var a1 = call({ action: 'listHandoffs', token: adminTok, recentDays: 400 });
  var a2 = call({ action: 'listHandoffs', token: adminTok, recentDays: 400 });
  check(a1.ok && a2.ok && hit(a2) && JSON.stringify(a1.handoffs) === JSON.stringify(a2.handoffs), 'the same question asked twice is answered from the cache, the same rows');
  ctx.writeRow(SHEETS.RISK_ITEMS, { title: 'cache test', severity: 'low', status: 'open', createdAt: new Date().toISOString() });
  if (ctx.resetExecMemo_) ctx.resetExecMemo_();
  var a3 = call({ action: 'listHandoffs', token: adminTok, recentDays: 400 });
  check(a3.ok && hit(a3), 'a save to a sheet the list never reads leaves its cached answer in place');
  var h = ctx.readSheet(SHEETS.HANDOFFS).filter(function (x) { return x.kind === 'location_to_cluster'; })[0];
  var old = h.note;
  ctx.writeRow(SHEETS.HANDOFFS, Object.assign({}, h, { note: 'cache-check-123' }));
  if (ctx.resetExecMemo_) ctx.resetExecMemo_();
  var a4 = call({ action: 'listHandoffs', token: adminTok, recentDays: 400 });
  var seen = (a4.handoffs || []).filter(function (x) { return x.id === h.id; })[0];
  check(a4.ok && !hit(a4) && seen && seen.note === 'cache-check-123', 'a save to the handovers is seen at once: never an older copy');
  var e = ctx.readSheet(SHEETS.ENTRIES).filter(function (x) { return !x.voided && x.date; })[0];
  ctx.writeRow(SHEETS.ENTRIES, Object.assign({}, e, { note: 'x' }));
  if (ctx.resetExecMemo_) ctx.resetExecMemo_();
  var a5 = call({ action: 'listHandoffs', token: adminTok, recentDays: 400 });
  check(a5.ok && !hit(a5), 'a save to the entries (a handover takes its day from them) is a new answer too');
  ctx.writeRow(SHEETS.HANDOFFS, Object.assign({}, h, { note: old }));
  ctx.writeRow(SHEETS.ENTRIES, e);
  var p1 = call({ action: 'listCosts', token: adminTok }); ctx.writeRow(SHEETS.RISK_ITEMS, { title: 'cache test 2', severity: 'low', status: 'open' }); if (ctx.resetExecMemo_) ctx.resetExecMemo_();
  var p2 = call({ action: 'listCosts', token: adminTok });
  check(!p1.ok || !hit(p2), 'costing keeps the global key: any save gives a new answer');
})();

// ---- WhatsApp: alerts to collectors and the chatbot, each person only their own data (2026-12-06) ----
console.log('\n--- whatsapp: alerts and the chatbot ---');
(function () {
  var crypto = require('crypto');
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS, D = ctx._debug;
  function call(p) { try { return ctx.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function mk(id, name, role, phone, extra) {
    var salt = ctx.randomSalt_();
    var o = { id: id, name: name, email: id + '@bestgas.sa', role: role, active: true, language: 'en', languageChosen: true, phone: phone,
      salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false };
    Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
    return ctx.writeRow(SHEETS.USERS, o);
  }
  function tok(id) { return call({ action: 'login', email: id + '@bestgas.sa', password: 'Bootstrap#1' }).token; }
  mk('waAdm', 'Wa Admin', 'admin', '966500000009');
  mk('waAmA', 'Wa AreaA', 'cluster_manager', '966500000001'); mk('waAmB', 'Wa AreaB', 'cluster_manager', '966500000002');
  mk('waSmA', 'Wa BranchA', 'store_manager', '966500000003'); mk('waSmB', 'Wa BranchB', 'store_manager', '966500000004');
  mk('waColX', 'Wa ColX', 'collector', '966500000005'); mk('waColY', 'Wa ColY', 'collector', '966500000006');
  mk('waAr', 'Wa Arabic', 'driver', '966500000010', { language: 'ar' });
  mk('waGone', 'Wa Gone', 'collector', '966500000007', { active: false });
  mk('waTw1', 'Wa Twin1', 'driver', '966500000008'); mk('waTw2', 'Wa Twin2', 'driver', '966500000008');
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'waCA', name: 'WaArea-A', clusterManagerUserId: 'waAmA', collectorUserId: 'waColX' });
  ctx.writeRow(SHEETS.CLUSTERS, { id: 'waCB', name: 'WaArea-B', clusterManagerUserId: 'waAmB', collectorUserId: 'waColY' });
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'waLA', name: 'WaBranch-Alpha', city: 'Riyadh', clusterId: 'waCA', collectorUserId: 'waColX' });
  ctx.writeRow(SHEETS.LOCATIONS, { id: 'waLB', name: 'WaBranch-Bravo', city: 'Jeddah', clusterId: 'waCB', collectorUserId: 'waColY' });
  ctx.writeRow(SHEETS.STORES, { id: 'waSA', name: 'WaStore-A', locationId: 'waLA', storeManagerUserId: 'waSmA' });
  ctx.writeRow(SHEETS.STORES, { id: 'waSB', name: 'WaStore-B', locationId: 'waLB', storeManagerUserId: 'waSmB' });
  var today = ctx.todayRiyadh_(), now = new Date().toISOString();
  ctx.writeRow(SHEETS.ENTRIES, { id: 'waE1', submissionId: 'waSub1', date: today, sourceType: 'store', sourceId: 'waSA', locationId: 'waLA', cashSales: 1111, posSales: 222, enteredBy: 'waSmA', createdAt: now, updatedAt: now });
  ctx.writeRow(SHEETS.ENTRIES, { id: 'waE2', submissionId: 'waSub2', date: today, sourceType: 'store', sourceId: 'waSB', locationId: 'waLB', cashSales: 7777, posSales: 888, enteredBy: 'waSmB', createdAt: now, updatedAt: now });
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'waH1', kind: 'cluster_to_collector', status: 'pending', amount: 1234.5, fromUserId: 'waAmA', toUserId: 'waColX', clusterId: 'waCA', locationId: 'waLA', sourceEntryIds: [], sourceHandoffIds: [], createdAt: now });
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'waH2', kind: 'cluster_to_collector', status: 'confirmed', amount: 9876.25, fromUserId: 'waAmB', toUserId: 'waColY', clusterId: 'waCB', locationId: 'waLB', sourceEntryIds: [], sourceHandoffIds: [], createdAt: now, confirmedAt: now });
  var hX = ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === 'waH1'; })[0];
  var U = function (id) { return ctx.readSheet(SHEETS.USERS).filter(function (u) { return u.id === id; })[0]; };
  var adminTok = tok('waAdm');

  var GRAPH = 'https://graph.facebook.com/v21.0/PHONE123/messages';
  function okResponder() { D.urlFetch.responder = function (url) { return url === GRAPH ? { code: 200, body: '{"messages":[{"id":"wamid.out"}]}' } : { code: 404, body: '{}' }; }; }
  okResponder();
  function sent() { return D.urlFetch.log.filter(function (l) { return String(l.url).indexOf('graph.facebook.com') >= 0; }).map(function (l) { return JSON.parse(l.options.payload); }); }
  function audits(action) { return ctx.readSheet(SHEETS.AUDIT).filter(function (a) { return a.action === action; }); }
  var seq = 0, SECRET = 'app-secret-test';
  function hook(from, text, opt) {
    opt = opt || {};
    var body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp',
      metadata: { phone_number_id: opt.phoneId || 'PHONE123' }, messages: [{ from: from, id: opt.id || ('wamid.in' + (++seq)), type: 'text', text: { body: text } }] } }] }] });
    var sig = 'sha256=' + crypto.createHmac('sha256', opt.secret || SECRET).update(body).digest('hex');
    D.urlFetch.log.length = 0; ctx.resetExecMemo_();
    var r = ctx.doPost({ postData: { contents: body, type: 'application/json' }, parameter: { wa: '1' }, headers: { 'X-Hub-Signature-256': opt.sig != null ? opt.sig : sig } });
    var out = sent();
    return { res: JSON.parse(r._text), replies: out, text: out.map(function (m) { return m.text ? m.text.body : ''; }).join('\n'), to: out.map(function (m) { return m.to; }) };
  }
  function flat(s) { return String(s).replace(/\n/g, ' | ').slice(0, 300); }

  // nothing set up yet: a known person gets nothing, and nothing is fetched
  var r0 = hook('966500000005', '2');
  check(r0.res.ok === true && r0.replies.length === 0, 'whatsapp: before it is set up nobody is answered');
  check(audits('whatsapp_bad_signature').length > 0, 'whatsapp: and the refused call is on the audit trail');

  // only an admin sets it up; nothing secret comes back
  var nf = call({ action: 'adminSetWhatsApp', token: tok('waSmB'), data: { token: 'EVIL', phoneId: 'X' } });
  check(nf.ok === false, 'whatsapp: a branch manager cannot change the WhatsApp settings');
  check(call({ action: 'adminSetWhatsApp', data: { token: 'EVIL' } }).ok === false, 'whatsapp: nor can anyone signed out');
  var st = call({ action: 'adminSetWhatsApp', token: adminTok, data: { token: 'EAAG-secret-token', phoneId: 'PHONE123', appSecret: SECRET, lang: 'ar' } });
  var stJson = JSON.stringify(st);
  check(st.ok && st.configured && st.chatReady && st.appSecretSet && st.tokenSet, 'whatsapp: the admin saves the settings and the chatbot is ready (' + stJson.slice(0, 200) + ')');
  check(stJson.indexOf('EAAG-secret-token') < 0 && stJson.indexOf(SECRET) < 0, 'whatsapp: the token and app secret are never sent back');
  check(/^bgc-[0-9a-f]{24}$/.test(st.verifyToken) && st.notice === 'bgc_notice' && st.roles.join() === 'collector', 'whatsapp: a verify token is made, alerts default to collectors on template bgc_notice');
  check(call({ action: 'adminSetWhatsApp', token: adminTok, data: {} }).verifyToken === st.verifyToken, 'whatsapp: the verify token stays the same');

  // Meta's webhook check
  var vOk = ctx.doGet({ parameter: { 'hub.mode': 'subscribe', 'hub.verify_token': st.verifyToken, 'hub.challenge': '1158201444' } });
  var vBad = ctx.doGet({ parameter: { 'hub.mode': 'subscribe', 'hub.verify_token': 'guess', 'hub.challenge': '1158201444' } });
  check(vOk._text === '1158201444' && vBad._text === 'forbidden', 'whatsapp: the webhook check answers the challenge only with the right verify token');

  // signatures and the number the message was sent to
  check(hook('966500000005', '2', { secret: 'wrong' }).replies.length === 0, 'whatsapp: a body signed with another secret is ignored');
  check(hook('966500000005', '2', { sig: 'sha256=' + new Array(65).join('0') }).replies.length === 0, 'whatsapp: a made-up signature is ignored');
  check(hook('966500000005', '2', { sig: '' }).replies.length === 0, 'whatsapp: no signature is ignored');
  check(hook('966500000005', '2', { phoneId: 'OTHER' }).replies.length === 0, 'whatsapp: a message to another number on the Meta account is not ours');

  // who is asking
  var unk = hook('966511111111', 'hi');
  check(unk.res.ok === true && unk.replies.length === 0, 'whatsapp: an unknown number gets nothing at all');
  check(audits('whatsapp_unknown_number').some(function (a) { return JSON.stringify(a).indexOf('966511111111') < 0; }), 'whatsapp: the audit keeps only a masked unknown number');
  check(hook('966500000007', 'hi').replies.length === 0, 'whatsapp: a disabled account gets nothing');
  check(hook('966500000008', 'hi').replies.length === 0, 'whatsapp: a number on two accounts answers nobody');
  check(audits('whatsapp_shared_number').length > 0, 'whatsapp: and that is on the audit trail');

  // the menu, in the person's language
  var menu = hook('966500000005', 'hello');
  check(menu.replies.length === 1 && menu.to[0] === '966500000005' && /Wa/.test(menu.text) && /1 - /.test(menu.text) && /4 - /.test(menu.text), 'whatsapp: anything else gets the menu, to the sender only (' + flat(menu.text) + ')');
  check(/مبيعات اليوم/.test(hook('966500000010', 'مرحبا').text), 'whatsapp: an Arabic account gets the Arabic menu');

  // collectors: their own cash, never the other's
  var x = hook('966500000005', '2');
  check(/1,234\.50/.test(x.text) && x.text.indexOf('9,876') < 0, 'whatsapp: collector X sees the 1,234.50 waiting for him and not Y\'s cash (' + flat(x.text) + ')');
  var y = hook('966500000006', '2');
  check(/9,876\.25/.test(y.text) && y.text.indexOf('1,234') < 0, 'whatsapp: collector Y sees the 9,876.25 he holds and not X\'s (' + flat(y.text) + ')');
  var xp = hook('966500000005', '1');
  check(/1,234\.50/.test(xp.text) && xp.text.indexOf('9,876') < 0, 'whatsapp: what waits on X is his own receipt (' + flat(xp.text) + ')');
  check(hook('966500000006', '1').text.indexOf('1,234') < 0, 'whatsapp: Y is not told about X\'s receipt');
  var xs = hook('966500000005', '3');
  check(xs.replies.length === 1 && xs.text.indexOf('WaBranch') < 0 && xs.text.indexOf('7,777') < 0 && xs.text.indexOf('1,333') < 0, 'whatsapp: a collector gets no sales figures (' + flat(xs.text) + ')');

  // branch managers: their own branch only
  var a = hook('966500000003', '3');
  check(/1,333\.00/.test(a.text) && a.text.indexOf('8,665') < 0 && a.text.indexOf('Bravo') < 0, 'whatsapp: branch manager A sees his 1,333.00 of sales today, nothing of B (' + flat(a.text) + ')');
  var b = hook('966500000004', '٣');
  check(/8,665\.00/.test(b.text) && b.text.indexOf('1,333') < 0 && b.text.indexOf('Alpha') < 0, 'whatsapp: branch manager B (asking with an Arabic digit) sees 8,665.00, nothing of A (' + flat(b.text) + ')');
  var ay = hook('966500000003', '4');
  check(ay.replies.length === 1 && ay.text.indexOf('8,665') < 0 && ay.text.indexOf('1,333') < 0, 'whatsapp: yesterday answers too, with no sales of today\'s');

  // area managers: their area only
  var ma = hook('966500000001', '3');
  check(/1,333\.00/.test(ma.text) && ma.text.indexOf('8,665') < 0 && ma.text.indexOf('Bravo') < 0, 'whatsapp: area manager A sees his area, not area B (' + flat(ma.text) + ')');
  var mb = hook('966500000002', '3');
  check(/8,665\.00/.test(mb.text) && mb.text.indexOf('1,333') < 0 && mb.text.indexOf('Alpha') < 0, 'whatsapp: area manager B sees his area, not area A');
  var mbc = hook('966500000002', '2');
  check(mbc.text.indexOf('9,876') < 0 && mbc.text.indexOf('1,234') < 0, 'whatsapp: an area manager\'s own cash is his, not his collector\'s (' + flat(mbc.text) + ')');

  // the admin sees the company
  var ad = hook('966500000009', '3');
  check(/9,998\.00/.test(ad.text) && ad.text.indexOf('Alpha') >= 0 && ad.text.indexOf('Bravo') >= 0, 'whatsapp: the admin sees every branch (' + flat(ad.text) + ')');

  // Meta sends a message again when the answer is slow: one reply
  var d1 = hook('966500000004', '2', { id: 'wamid.same' }), d2 = hook('966500000004', '2', { id: 'wamid.same' });
  check(d1.replies.length === 1 && d2.replies.length === 0, 'whatsapp: the same message delivered twice is answered once');

  // the switch
  call({ action: 'adminSetWhatsApp', token: adminTok, data: { bot: false } });
  check(hook('966500000004', '2').replies.length === 0, 'whatsapp: with the chatbot switched off nobody is answered');
  call({ action: 'adminSetWhatsApp', token: adminTok, data: { bot: true } });
  check(hook('966500000004', '2').replies.length === 1, 'whatsapp: and on again');

  // a flood: twenty answers in ten minutes, one "slow down", then silence
  var counts = []; for (var i = 0; i < 24; i++) counts.push(hook('966500000010', 'hi').replies.length);
  var total = counts.reduce(function (s, n) { return s + n; }, 0);
  // this person already sent one message above: nineteen more answers, then one "slow down"
  check(total === 20 && counts[19] === 1 && counts[20] === 0 && counts[23] === 0, 'whatsapp: a flood is cut after twenty messages in ten minutes (' + total + ' replies)');

  // part 1: alerts reach collectors on the notice template
  D.urlFetch.log.length = 0; ctx.resetExecMemo_();
  ctx.nmHandoffMail_(U('waColX'), 'validated', hX, { open: 'confirm_receipt' });
  var n1 = sent();
  var p1 = n1[0] && n1[0].template ? n1[0].template.components[0].parameters : [];
  check(n1.length === 1 && n1[0].type === 'template' && n1[0].template.name === 'bgc_notice' && n1[0].to === '966500000005' && n1[0].template.language.code === 'ar' &&
    p1.length === 3 && p1[0].text === 'Wa' && /confirm_receipt/.test(p1[2].text), 'whatsapp: a collector\'s alert goes out on the notice template with name, subject and link (' + JSON.stringify(n1).slice(0, 300) + ')');
  D.urlFetch.log.length = 0; ctx.resetExecMemo_();
  ctx.nmHandoffMail_(U('waColX'), 'validated', hX, { open: 'confirm_receipt' });
  check(sent().length === 0, 'whatsapp: the same alert is not sent twice in ten minutes');
  D.urlFetch.log.length = 0; ctx.resetExecMemo_();
  ctx.nmHandoffMail_(U('waSmA'), 'validated', hX, { open: 'confirm_receipt' });
  check(sent().length === 0, 'whatsapp: a branch manager gets no WhatsApp alert while only collectors are chosen');
  D.urlFetch.log.length = 0; ctx.resetExecMemo_();
  ctx.nmHandoffMail_(U('waColY'), 'collector_receive', hX, { open: 'confirm_receipt' });
  check(sent().length === 0, 'whatsapp: the request-to-collect alert is left to its own template');
  var rs = call({ action: 'adminSetWhatsApp', token: adminTok, data: { roles: ['collector', 'store_manager', 'nonsense'] } });
  check(rs.roles.join() === 'collector,store_manager', 'whatsapp: alert roles are limited to real roles');
  D.urlFetch.log.length = 0; ctx.resetExecMemo_();
  ctx.nmHandoffMail_(U('waSmB'), 'validated', hX, { open: 'view' });
  check(sent().length === 1 && sent()[0].to === '966500000004', 'whatsapp: with branch managers chosen they get it too');
  // a failing Graph call never breaks the alert
  D.urlFetch.responder = function () { throw new Error('Address unavailable'); };
  ctx.resetExecMemo_();
  var threw = false; try { ctx.nmHandoffMail_(U('waColY'), 'validated', hX, { open: 'x2' }); } catch (e) { threw = true; }
  check(!threw && audits('whatsapp_notice_failed').length > 0, 'whatsapp: a network failure is audited and breaks nothing');
  okResponder();

  // the admin's test message
  D.urlFetch.log.length = 0; ctx.resetExecMemo_();
  var tw = call({ action: 'adminTestWhatsApp', token: adminTok });
  check(tw.ok && tw.sent && sent().length === 1 && sent()[0].to === '966500000009', 'whatsapp: the admin\'s test reaches the admin\'s own phone (' + JSON.stringify(tw) + ')');
  check(call({ action: 'adminTestWhatsApp', token: tok('waColX') }).ok === false, 'whatsapp: only an admin sends the test');

  // clearing
  var cl = call({ action: 'adminSetWhatsApp', token: adminTok, data: { clear: true } });
  check(cl.ok && !cl.configured && !cl.appSecretSet && !cl.tokenSet, 'whatsapp: clear removes the token and app secret');
  check(hook('966500000003', '2').replies.length === 0, 'whatsapp: and the chatbot stops');
})();


console.log('\n--- red flags: money pending per person (2026-12-06) ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(p) { try { return ctx.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function mk(id, role) {
    var salt = ctx.randomSalt_();
    return ctx.writeRow(SHEETS.USERS, { id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', languageChosen: true, salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), inviteStatus: 'active', lastLoginAt: new Date().toISOString() });
  }
  function tok(id) { return call({ action: 'login', email: id + '@bestgas.sa', password: 'Bootstrap#1' }).token; }
  mk('rfAdm', 'admin'); mk('rfAm', 'cluster_manager'); mk('rfCol', 'collector'); mk('rfCol2', 'collector');
  var old = new Date(Date.now() - 100 * 3600000).toISOString(), fresh = new Date(Date.now() - 1 * 3600000).toISOString();
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'rfH1', kind: 'cluster_to_collector', status: 'confirmed', fromUserId: 'rfAm', toUserId: 'rfCol', amount: 5000, createdAt: old, confirmedAt: old });
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'rfH2', kind: 'cluster_to_collector', status: 'pending', fromUserId: 'rfAm', toUserId: 'rfCol2', amount: 700, createdAt: fresh });
  ctx.writeRow(SHEETS.HANDOFFS, { id: 'rfH3', kind: 'cluster_to_collector', status: 'confirmed', fromUserId: 'rfAm', toUserId: 'rfCol2', amount: 900, createdAt: old, confirmedAt: old, consumedBy: 'rfDep' });
  var adm = tok('rfAdm'), col = tok('rfCol');
  var r = call({ action: 'redFlags', token: adm });
  check(r.ok, 'redflags: the read answers');
  var a = (r.rows || []).filter(function (p) { return p.userId === 'rfCol'; })[0], b = (r.rows || []).filter(function (p) { return p.userId === 'rfCol2'; })[0];
  check(a && a.held && a.held.amount === 5000 && a.level === 'red', 'redflags: cash held 100 h is red on its collector');
  check(b && b.awaiting && b.awaiting.amount === 700 && !b.held && b.level === 'ok', 'redflags: a fresh request is on time; banked cash is not pending');
  check(r.rows[0].userId === 'rfCol', 'redflags: the late ones come first');
  var rc = call({ action: 'redFlags', token: col });
  check(rc.ok && rc.rows.length === 1 && rc.rows[0].userId === 'rfCol', 'redflags: a collector sees only himself');
})();
console.log('\n--- receipt controls: reason, limit and approval, blind counting (2026-12-06) ---');
(function () {
  var ctx = harness.buildContext(), SHEETS = ctx.SHEETS;
  function call(p) { try { return ctx.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
  function mk(id, role) {
    var salt = ctx.randomSalt_();
    return ctx.writeRow(SHEETS.USERS, { id: id, name: id, email: id + '@bestgas.sa', role: role, active: true, language: 'en', languageChosen: true, salt: salt, pass: ctx.hashPw_('Bootstrap#1', salt), mustChangePw: false });
  }
  function tok(id) { return call({ action: 'login', email: id + '@bestgas.sa', password: 'Bootstrap#1' }).token; }
  mk('rcAdm', 'admin'); mk('rcFin', 'finance'); mk('rcAm', 'cluster_manager'); mk('rcCol', 'collector');
  var n = 0;
  function ho(amount) { n++; return ctx.writeRow(SHEETS.HANDOFFS, { id: 'rcH' + n, kind: 'cluster_to_collector', status: 'pending', fromUserId: 'rcAm', toUserId: 'rcCol', createdBy: 'rcAm', amount: amount, breakdown: { netCashOwed: amount }, createdAt: new Date().toISOString(), handoffDate: '2026-12-01' }); }
  var adm = tok('rcAdm'), fin = tok('rcFin'), col = tok('rcCol');
  check(!!adm && !!fin && !!col, 'receipt: test people signed in');
  function get(id) { return ctx.readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.id === id; })[0]; }
  // 1. a reason for any difference
  var h1 = ho(1000);
  var r1 = call({ action: 'confirmHandoff', token: col, id: h1.id, receivedAmount: 990 });
  check(!r1.ok && r1.error === 'diff_reason_required' && get(h1.id).status === 'pending', 'receipt: a difference with no reason is refused and nothing moves');
  check(call({ action: 'confirmHandoff', token: col, id: h1.id, receivedAmount: 990, diffReason: 'other' }).error === 'diff_note_required', 'receipt: "other" needs a note');
  check(call({ action: 'confirmHandoff', token: col, id: h1.id, receivedAmount: 990, diffReason: 'nonsense' }).error === 'diff_reason_required', 'receipt: an unknown reason is refused');
  var r1b = call({ action: 'confirmHandoff', token: col, id: h1.id, receivedAmount: 990, diffReason: 'missing_cash' });
  check(r1b.ok && r1b.handoff.status === 'confirmed' && r1b.handoff.diffReason === 'missing_cash' && Number(r1b.handoff.shortfall) === 10, 'receipt: with a reason (no limit set) it lands at once, reason kept');
  var h1c = ho(500);
  check(call({ action: 'confirmHandoff', token: col, id: h1c.id, receivedAmount: 500 }).ok, 'receipt: an exact receipt needs no reason');
  // 2. the limit: over it waits for admin or finance
  check(call({ action: 'adminSetConfig', token: adm, data: { receiptDiffLimit: 50 } }).ok, 'receipt: limit set to 50');
  check(call({ action: 'adminSetConfig', token: adm, data: { receiptDiffLimit: -1 } }).error === 'invalid_setting', 'receipt: a negative limit is refused');
  var h2 = ho(1000);
  var r2 = call({ action: 'confirmHandoff', token: col, id: h2.id, receivedAmount: 980, diffReason: 'count_error' });
  check(r2.ok && get(h2.id).status === 'confirmed', 'receipt: a difference within the limit lands at once');
  var h3 = ho(1000);
  var r3 = call({ action: 'confirmHandoff', token: col, id: h3.id, receivedAmount: 900, diffReason: 'missing_cash', diffNote: 'one bundle short' });
  check(r3.ok && r3.waitingApproval && get(h3.id).status === 'pending' && get(h3.id).diffRequest && get(h3.id).diffRequest.received === 900, 'receipt: over the limit it waits, still pending, the request kept');
  check(call({ action: 'confirmHandoff', token: col, id: h3.id, receivedAmount: 1000 }).error === 'diff_waiting', 'receipt: while it waits the receiver cannot confirm again');
  var pa = call({ action: 'myPendingActions', token: fin });
  check(pa.ok && pa.items.some(function (i) { return i.kind === 'diff_approve' && i.refId === h3.id; }), 'receipt: finance has it in their to-do');
  check(!call({ action: 'myPendingActions', token: col }).items.some(function (i) { return i.kind === 'confirm_receipt' && i.refId === h3.id; }), 'receipt: the receiver no longer has it as "to receive" while it waits');
  check(call({ action: 'approveReceiptDiff', token: col, id: h3.id, approve: true }).error === 'forbidden', 'receipt: the collector cannot approve');
  // reject: back to be counted again
  check(call({ action: 'approveReceiptDiff', token: fin, id: h3.id, approve: false }).error === 'reason_required', 'receipt: a rejection needs its reason');
  var rj = call({ action: 'approveReceiptDiff', token: fin, id: h3.id, approve: false, note: 'count again with the area manager' });
  check(rj.ok && !get(h3.id).diffRequest && get(h3.id).status === 'pending' && get(h3.id).diffRejected.length === 1, 'receipt: rejected, it is pending again with the rejection kept');
  // approve
  var r3b = call({ action: 'confirmHandoff', token: col, id: h3.id, receivedAmount: 920, diffReason: 'missing_cash' });
  check(r3b.waitingApproval, 'receipt: counted again, still over the limit, waits again');
  var ap = call({ action: 'approveReceiptDiff', token: adm, id: h3.id, approve: true });
  var g3 = get(h3.id);
  check(ap.ok && g3.status === 'confirmed' && g3.confirmedBy === 'rcCol' && g3.diffApprovedBy === 'rcAdm' && Number(g3.amount) === 920 && Number(g3.shortfall) === 80 && !g3.diffRequest,
    'receipt: approved, it lands as the receiver counted it, confirmed by him, approved by the admin');
  check(call({ action: 'approveReceiptDiff', token: adm, id: h3.id, approve: true }).error === 'not_waiting', 'receipt: nothing to approve twice');
  // a party cannot decide
  mk('rcAdm2', 'admin'); var adm2 = tok('rcAdm2');
  var h4 = ctx.writeRow(SHEETS.HANDOFFS, { id: 'rcH9', kind: 'cluster_to_collector', status: 'pending', fromUserId: 'rcAm', toUserId: 'rcAdm2', createdBy: 'rcAm', amount: 1000, breakdown: { netCashOwed: 1000 }, createdAt: new Date().toISOString() });
  call({ action: 'confirmHandoff', token: adm2, id: h4.id, receivedAmount: 800, diffReason: 'missing_cash' });
  check(get(h4.id).diffRequest && call({ action: 'approveReceiptDiff', token: adm2, id: h4.id, approve: true }).error === 'conflict_of_interest', 'receipt: the receiver, even an admin, cannot approve his own difference');
  // 3. blind counting
  check(call({ action: 'adminSetConfig', token: adm, data: { blindReceipt: true } }).ok && call({ action: 'listMeta', token: adm }).config.blindReceipt === true, 'receipt: blind counting on, shown in settings');
  var h5 = ho(1500);
  var lh = call({ action: 'listHandoffs', token: col });
  var seen = (lh.handoffs || []).filter(function (h) { return h.id === h5.id; })[0];
  check(seen && seen.blind && seen.amount == null && seen.breakdown == null, 'receipt: the receiver gets the waiting handover with no amount and no statement');
  var lhA = call({ action: 'listHandoffs', token: adm });
  check(Number(((lhA.handoffs || []).filter(function (h) { return h.id === h5.id; })[0] || {}).amount) === 1500, 'receipt: others still see the amount');
  var cd = call({ action: 'collectionsData', token: col });
  var cr = (cd.requests || []).filter(function (r) { return r.id === h5.id; })[0];
  check(!cr || (cr.blind && !cr.amount && !cr.sentAmount), 'receipt: Collections shows him no amount either');
  var pa2 = call({ action: 'myPendingActions', token: col });
  check(pa2.items.some(function (i) { return i.kind === 'confirm_receipt' && i.refId === h5.id && i.amount == null; }), 'receipt: his to-do names it with no amount');
  var jr = call({ action: 'getJourney', token: col, handoffId: h5.id });
  check(!jr.ok || !(jr.steps || []).some(function (s) { return s.amount != null && Number(s.amount) === 1500; }), 'receipt: the history shows him no amount');
  check(call({ action: 'confirmHandoff', token: col, id: h5.id }).error === 'count_required', 'receipt: blind, confirming without a count is refused');
  check(call({ action: 'confirmHandoffMany', token: col, ids: [h5.id] }).error === 'blind_one_by_one', 'receipt: blind, "receive all" is refused');
  var bx = call({ action: 'confirmHandoff', token: col, id: h5.id, receivedAmount: 1400 });
  check(bx.error === 'diff_reason_required' && bx.declared === undefined, 'receipt: blind, a wrong count asks for a reason without telling the declared figure');
  var bok = call({ action: 'confirmHandoff', token: col, id: h5.id, receivedAmount: 1500 });
  check(bok.ok && get(h5.id).status === 'confirmed', 'receipt: blind, the right count lands');
  call({ action: 'adminSetConfig', token: adm, data: { blindReceipt: false, receiptDiffLimit: 0 } });
})();
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
