/**
 * Reconciliation.gs — bank statement import and matching against recorded
 * deposits. Closes the loop between "the collector said they deposited it"
 * (handoffs of kind 'deposit', self-reported bankReference) and "the bank
 * actually shows it arrived" (an imported statement line). Admin/Finance
 * only — same authority split as dispute resolution (requireAdminOrFinance_
 * in Admin.gs), not just company-wide visibility. See CLAUDE.md.
 */

// A bank line and a deposit match when the amount is equal (to the cent)
// and the dates are within this many days of each other — deposits often
// post to the bank a day or two after being recorded here.
var RECON_DATE_WINDOW_DAYS = 3;
var RECON_AMOUNT_TOLERANCE = 0.01;

function requireReconciliationAccess_(user) {
  if (user.role !== 'admin' && user.role !== 'finance') throw new Error('forbidden');
}
// Seeing the reconciliation is wider than acting on it: the Deputy
// Operations Manager reviews it too, but only Admin/Finance import and match.
function requireReconciliationView_(user) {
  // who sees it beside admin and finance is the admin's table (2026-12-11, PERM_DEFS_ in Admin.gs)
  if (!can_(user, 'reconcile_view')) throw new Error('forbidden');
}

function unmatchedDeposits_() {
  return readSheet(SHEETS.HANDOFFS).filter(function (h) {
    return h.kind === 'deposit' && h.status === 'completed' && !h.reconciled;
  });
}

function unmatchedBankLines_() {
  return readSheet(SHEETS.BANK_LINES).filter(function (l) { return l.status === 'unmatched'; });
}

function daysBetween_(isoA, isoB) {
  var a = new Date(isoA).getTime(), b = new Date(isoB).getTime();
  return Math.abs(a - b) / 86400000;
}

// Links one bank line to one deposit handoff both ways — never called with
// an already-matched line or an already-reconciled deposit.
function stampReconciliation_(line, deposit, user) {
  var at = new Date().toISOString();
  line.status = 'matched';
  line.matchedHandoffId = deposit.id;
  line.matchedAt = at;
  line.matchedBy = user.id;
  deposit.reconciled = true;
  deposit.reconciledAt = at;
  deposit.reconciledLineId = line.id;
}
function linkReconciliation_(line, deposit, user) {
  stampReconciliation_(line, deposit, user);
  writeRow(SHEETS.BANK_LINES, line);
  writeRow(SHEETS.HANDOFFS, deposit);
}

// Runs after every import: for each unmatched line, auto-link it only when
// exactly one unmatched deposit fits (same amount, within the date window).
// An ambiguous fit (more than one candidate) is deliberately left for a
// human to resolve manually rather than guessed at.
function autoMatchBankLines_(user) {
  var lines = unmatchedBankLines_();
  var deposits = unmatchedDeposits_();
  var matched = 0, doneLines = [], doneDeposits = [];
  lines.forEach(function (line) {
    var candidates = deposits.filter(function (d) {
      // a deposit reduced after banking (adminCancelBanked) is still the figure the bank received
      return Math.abs(Number(d.originalBankAmount != null ? d.originalBankAmount : d.amount) - Number(line.amount)) < RECON_AMOUNT_TOLERANCE &&
        daysBetween_(depBankedAt_(d), line.date) <= RECON_DATE_WINDOW_DAYS;
    });
    if (candidates.length === 1) {
      stampReconciliation_(line, candidates[0], user);
      doneLines.push(line); doneDeposits.push(candidates[0]);
      deposits = deposits.filter(function (d) { return d.id !== candidates[0].id; });
      matched++;
    }
  });
  writeRows_(SHEETS.BANK_LINES, doneLines);
  writeRows_(SHEETS.HANDOFFS, doneDeposits);
  return matched;
}

function actionImportBankStatement_(req, user) {
  requireReconciliationAccess_(user);
  var rows = Array.isArray(req.rows) ? req.rows : [];
  if (!rows.length) return { ok: false, error: 'invalid_input' };
  if (rows.length > 1000) return { ok: false, error: 'too_many_rows' };

  // A statement imported twice, or two statements that overlap: a line already on file is
  // skipped, or its copy would reconcile a deposit the bank never showed (2026-10-30). Two
  // equal lines in one statement are two real lines, so they are counted, not merged.
  function lineKey(l) { return String(l.date).slice(0, 10) + '|' + Number(l.amount).toFixed(2) + '|' + String(l.reference || '').trim(); }
  var onFile = {}, fresh = [], skipped = 0;
  readSheet(SHEETS.BANK_LINES).forEach(function (l) { var k = lineKey(l); onFile[k] = (onFile[k] || 0) + 1; });
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i] || {};
    if (!r.date || r.amount == null || r.amount === '') continue;
    var line = {
      id: Utilities.getUuid(),
      date: r.date,
      amount: Number(r.amount),
      reference: r.reference || '',
      status: 'unmatched',
      matchedHandoffId: null,
      importedBy: user.id
    };
    var key = lineKey(line);
    if (onFile[key]) { onFile[key]--; skipped++; continue; }
    fresh.push(line);
  }
  costAppendMany_(SHEETS.BANK_LINES, fresh);
  var imported = fresh.length;
  var matched = autoMatchBankLines_(user);
  logAudit_('import_bank_statement', user.id, imported + ' rows, ' + matched + ' auto-matched' + (skipped ? ', ' + skipped + ' already on file' : ''));
  return { ok: true, imported: imported, autoMatched: matched, skipped: skipped };
}

function actionReconciliationSummary_(req, user) {
  requireReconciliationView_(user);
  var allDeposits = readSheet(SHEETS.HANDOFFS).filter(function (h) { return h.kind === 'deposit' && h.status === 'completed'; });
  var reconciledCount = allDeposits.filter(function (d) { return d.reconciled; }).length;
  var unmatchedDep = unmatchedDeposits_().sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
  var unmatchedLn = unmatchedBankLines_().sort(function (a, b) { return new Date(b.date) - new Date(a.date); });
  return {
    ok: true,
    totalDeposits: allDeposits.length,
    reconciledCount: reconciledCount,
    unmatchedDeposits: unmatchedDep,
    unmatchedLines: unmatchedLn
  };
}

function actionManualMatchReconciliation_(req, user) {
  requireReconciliationAccess_(user);
  var line = getById_(SHEETS.BANK_LINES, req.lineId);
  var deposit = getById_(SHEETS.HANDOFFS, req.handoffId);
  if (!line || !deposit) return { ok: false, error: 'not_found' };
  if (line.status !== 'unmatched') return { ok: false, error: 'line_already_matched' };
  if (deposit.kind !== 'deposit' || deposit.reconciled || deposit.status === 'voided') return { ok: false, error: 'deposit_not_eligible' };
  // nobody reconciles a deposit they made themselves (security review 2026-10-04)
  if (deposit.fromUserId === user.id || deposit.createdBy === user.id) return { ok: false, error: 'conflict_of_interest' };
  linkReconciliation_(line, deposit, user);
  logAudit_('manual_match_reconciliation', user.id, line.id + ' -> ' + deposit.id);
  return { ok: true };
}

// Undoes a match — mistakes happen (wrong line picked, duplicate statement
// row). Never destructive to the deposit itself, only clears the link.
function actionUnmatchReconciliation_(req, user) {
  requireReconciliationAccess_(user);
  var reason = String(req.reason || '').trim().slice(0, 1000);
  if (!reason) return { ok: false, error: 'reason_required' };
  var line = getById_(SHEETS.BANK_LINES, req.lineId);
  if (!line) return { ok: false, error: 'not_found' };
  var deposit = line.matchedHandoffId ? getById_(SHEETS.HANDOFFS, line.matchedHandoffId) : null;

  line.status = 'unmatched';
  line.matchedHandoffId = null;
  line.matchedAt = null;
  line.matchedBy = null;
  writeRow(SHEETS.BANK_LINES, line);

  if (deposit) {
    deposit.reconciled = false;
    deposit.reconciledAt = null;
    deposit.reconciledLineId = null;
    // the bank saw it once: the day behind it can no longer be cancelled in two steps
    deposit.wasReconciled = true;
    deposit.unmatchReason = reason;
    writeRow(SHEETS.HANDOFFS, deposit);
  }
  logAudit_('unmatch_reconciliation', user.id, line.id + ': ' + reason);
  return { ok: true };
}
