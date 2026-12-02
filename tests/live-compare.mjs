// The deep check before the switch: the live data, two engines, every answer compared.
//
// A snapshot of the live Sheet (server/deploy/windows/snapshot.ps1, kept on the owner's PC, never
// committed) is loaded into BOTH backends in this process:
//   - stub-harness.js: the .gs files over a fake Google Sheet, i.e. the live Apps Script behaviour;
//   - stub-harness-supabase.js: the same .gs files run by the engine over real Postgres (PGlite),
//     i.e. what the new server runs.
// Then the same read requests are asked of both as the same people: every active user for the
// everyday screens, one person of each role for every report and period (each of the last 14 days,
// each month, the profitability report day by day and month by month). Every answer must be equal,
// apart from the token and the clock fields listed in VOLATILE.
//   TZ=UTC node tests/live-compare.mjs C:\BestGas\snapshot\live-....json [report-file]
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const snapPath = process.argv[2];
const reportPath = process.argv[3] || null;
if (!snapPath) { console.error('usage: node tests/live-compare.mjs <snapshot.json> [report-file]'); process.exit(2); }
const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
const t0 = Date.now();
const out = [];
const say = (s) => { console.log(s); out.push(s); };

// ---- the two backends, loaded with the same rows and properties ----
function load(ctx, label) {
  const t = Date.now();
  for (const tab of snap.tabs) {
    if (!/^[A-Za-z0-9_ .:-]{1,100}$/.test(tab.name)) continue;          // the empty Arabic default tab
    const sh = ctx.sheet_(tab.name);
    if (!tab.rows.length) continue;
    sh.getRange(2, 1, tab.rows.length, 3).setValues(tab.rows.map((r) => [r[0], r[1], r[2]]));
  }
  const props = ctx._debug.scriptProps;
  for (const [k, v] of Object.entries(snap.props)) props[k] = String(v);
  ctx.resetExecMemo_();
  say(`${label}: loaded ${snap.tabs.reduce((n, t) => n + t.rows.length, 0)} rows in ${((Date.now() - t) / 1000).toFixed(1)} s`);
}
const sheets = require('./stub-harness.js').buildContext();
// real Apps Script keeps the '=' padding of web-safe base64, as the engine does
sheets.Utilities.base64EncodeWebSafe = (x) => (Array.isArray(x) ? Buffer.from(x) : Buffer.from(String(x))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
load(sheets, 'Sheets engine (live behaviour)');
const pg = require('./stub-harness-supabase.js').buildContext();
load(pg, 'New engine over Postgres');
// both harnesses run the live constants (buildContext switches the purchases gate off in both)

// ---- who and what ----
const users = snap.tabs.find((t) => t.name === 'users').rows.map((r) => Object.assign(JSON.parse(r[1]), { id: r[0] }))
  .filter((u) => u.active !== false);
const byRole = {};
for (const u of users) (byRole[u.role] = byRole[u.role] || []).push(u);
const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const day = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 86400e3).toISOString().slice(0, 10);
const yest = day(1);
const months = [];
{ const firstEntry = (snap.tabs.find((t) => t.name === 'daily_entries').rows.map((r) => JSON.parse(r[1]).date).filter(Boolean).sort()[0] || today).slice(0, 7);
  for (let m = firstEntry; m <= today.slice(0, 7);) { months.push(m); const [y, mo] = m.split('-').map(Number); m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; } }
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); const e = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); return e > today ? today : e; };
const days = []; for (let i = 14; i >= 1; i--) days.push(day(i));

const EVERYDAY = [
  ['bootstrap', {}], ['listMeta', {}], ['myPendingActions', {}], ['listEntries', {}], ['listHandoffs', {}],
  ['getDashboardAll', { dateFrom: yest, dateTo: yest }], ['getSalesReport', { dateFrom: day(7), dateTo: yest }],
  ['collectionsData', { dateFrom: day(30), dateTo: today }], ['getInventoryLive', {}], ['missingEntryBranches', {}],
  ['listAreaBulkBatches', {}], ['listStockCounts', {}]
];
const REPORTS = [];
for (const d of days) {
  REPORTS.push(['getDashboardAll', { dateFrom: d, dateTo: d }], ['getSalesReport', { dateFrom: d, dateTo: d }],
    ['getProfitReport', { dateFrom: d, dateTo: d }]);
}
for (const m of months) {
  const p = { dateFrom: m + '-01', dateTo: monthEnd(m) };
  REPORTS.push(['getDashboardAll', p], ['getSalesReport', p], ['getProfitReport', p], ['getProfitReport', Object.assign({ compare: true }, p)],
    ['getProfitReport', Object.assign({ basis: 'qty' }, p)], ['getInventoryReport', p], ['getCostReport', { monthFrom: m, monthTo: m }],
    ['collectionsData', p], ['getShortfallByEntrant', p]);
}
REPORTS.push(['getProfitReport', { dateFrom: months[0] + '-01', dateTo: today }], ['getCostReport', { monthFrom: months[0], monthTo: today.slice(0, 7) }],
  ['getDashboardComparison', {}], ['getHeldCashTrend', {}], ['getReconciliation', {}], ['listRiskItems', {}], ['listCosts', {}],
  ['getCustomerBalances', {}], ['listCustomerPayments', {}], ['listInvoices', {}], ['getInvoiceCandidates', {}], ['listAudit', { limit: 300 }],
  ['listDashboard', {}], ['listArchiveRuns', {}]);

// ---- ask both ----
const VOLATILE = new Set(['token', '_ms', 'asOf', 'generatedAt', 'now', 'serverTime']);
const strip = (o) => JSON.stringify(o, (k, v) => VOLATILE.has(k) ? undefined : v);
function ask(ctx, uid, epoch, action, params) {
  ctx.resetExecMemo_();
  const token = ctx.issueToken_(uid, epoch);
  ctx.resetExecMemo_();
  try { return ctx.route_(Object.assign({ action, token }, JSON.parse(JSON.stringify(params)))); }
  catch (e) { return { ok: false, error: 'threw: ' + String(e && e.message || e).slice(0, 120) }; }
}
const stats = {}; const diffs = [];
let n = 0;
function compare(u, action, params) {
  const a = ask(sheets, u.id, u.tokenEpoch || 0, action, params);
  const b = ask(pg, u.id, u.tokenEpoch || 0, action, params);
  const A = strip(a), B = strip(b);
  const key = action + (params.dateFrom && params.dateFrom === params.dateTo ? ' (one day)' : params.dateFrom ? ' (period)' : '');
  const s = stats[key] = stats[key] || { same: 0, diff: 0, ok: 0 };
  n++;
  if (A === B) { s.same++; if (a && a.ok) s.ok++; return; }
  s.diff++;
  let i = 0; while (i < A.length && A[i] === B[i]) i++;
  diffs.push(`${u.role} ${action} ${JSON.stringify(params)}\n    live: ...${A.slice(Math.max(0, i - 120), i + 120)}\n    new:  ...${B.slice(Math.max(0, i - 120), i + 120)}`);
}

const everyday = users;
say(`\nEveryday screens: ${everyday.length} active users x ${EVERYDAY.length} screens`);
for (const u of everyday) for (const [a, p] of EVERYDAY) compare(u, a, p);
say(`  ${n} answers compared (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
const reps = Object.values(byRole).map((list) => list[0]);
say(`Reports: one person of each of ${reps.length} roles x ${REPORTS.length} reports and periods (days ${days[0]}..${days[days.length - 1]}, months ${months.join(', ')})`);
const n0 = n;
for (const u of reps) for (const [a, p] of REPORTS) compare(u, a, p);
say(`  ${n - n0} answers compared (${((Date.now() - t0) / 1000).toFixed(0)} s)`);

say('\nscreen / report                         same   different   (answers with data)');
for (const [k, s] of Object.entries(stats).sort()) say(`${k.padEnd(38)} ${String(s.same).padStart(6)} ${String(s.diff).padStart(9)}   (${s.ok})`);
const total = Object.values(stats).reduce((x, s) => ({ same: x.same + s.same, diff: x.diff + s.diff }), { same: 0, diff: 0 });
say(`\nTOTAL: ${total.same + total.diff} answers, ${total.same} identical, ${total.diff} different, in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (diffs.length) { say('\nfirst differences:'); diffs.slice(0, 25).forEach((d) => say(d)); }
if (reportPath) fs.writeFileSync(reportPath, out.join('\n') + (diffs.length > 25 ? '\n\nall differences:\n' + diffs.join('\n') : ''));
process.exit(total.diff ? 1 : 0);
