// Does the move lose or change anything? The whole of tests/run.js is played on the Sheets
// backend (stub-harness.js, the code exactly as live), which leaves a company with thousands of
// rows in every sheet. That Sheet is then moved with tools/import-live.mjs through a fake bridge
// into real Postgres, the server is started on it, and the same read requests are asked of both
// backends, as the same people. The answers must be identical (only token and _ms differ).
//   TZ=UTC node tests/import-fidelity.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const sreq = createRequire(path.join(ROOT, 'supabase', 'package.json'));
let pass = 0, fail = 0;
const check = (c, label) => { if (c) pass++; else { fail++; console.log('FAIL: ' + label); } };

// ---- 1. the company, on the Sheets backend ----
const harness = require('./stub-harness.js');
let live = null;
const realBuild = harness.buildContext;
// real Apps Script keeps the '=' padding of web-safe base64 (the engine does too); the old harness
// drops it, which would make every password hash and token signature differ after the move
harness.buildContext = function () {
  const c = realBuild();
  c.Utilities.base64EncodeWebSafe = (x) => (Array.isArray(x) ? Buffer.from(x) : Buffer.from(String(x))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  if (!live) live = c; return c;
};
const origLog = console.log, realExit = process.exit;
console.log = () => {}; process.exit = (c) => { throw { __exit: c }; };
try { require('./run.js'); } catch (e) { if (!(e && '__exit' in e)) { console.log = origLog; throw e; } }
console.log = origLog; process.exit = realExit;
harness.buildContext = realBuild;
const D = live._debug;
const tabNames = Object.keys(D.sheets);
const total = tabNames.reduce((n, t) => n + Math.max(D.sheets[t]._rows.length - 1, 0), 0);
console.log(`Sheets backend after tests/run.js: ${tabNames.length} tabs, ${total} rows`);

// ---- 2. Postgres + a fake bridge serving that Sheet ----
const { PGlite } = await import(pathToFileURL(sreq.resolve('@electric-sql/pglite')).href);
const { PGLiteSocketServer } = await import(pathToFileURL(sreq.resolve('@electric-sql/pglite-socket')).href);
sreq('../tools/build-edge-bundle.js').build();
const db = await PGlite.create();
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);`);
for (const f of fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).sort()) await db.exec(fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', f), 'utf8'));
const PGPORT = 5500 + Math.floor(Math.random() * 90);
const pgs = new PGLiteSocketServer({ db, port: PGPORT, host: '127.0.0.1' });
await pgs.start();

const cell = (v) => v instanceof Date ? v.toISOString() : String(v == null ? '' : v);
const bridge = http.createServer((rq, rs) => {
  let b = ''; rq.on('data', (c) => { b += c; }); rq.on('end', () => {
    const j = JSON.parse(b); let out;
    if (j.secret !== 'bridge-test') out = { ok: false, error: 'forbidden' };
    else if (j.op === 'exportTabs') out = { ok: true, tabs: tabNames.map((n) => ({ name: n, rows: D.sheets[n]._rows.length - 1 })) };
    else if (j.op === 'exportTab') out = D.sheets[j.tab] ? { ok: true, tab: j.tab, rows: D.sheets[j.tab]._rows.slice(1).map((r) => [cell(r[0]), cell(r[1]), cell(r[2])]) } : { ok: false, error: 'not_found' };
    else if (j.op === 'exportProps') { const p = { ...D.scriptProps }; delete p.SECRET; delete p.GRAPH_CLIENT_SECRET; out = { ok: true, props: p }; }
    else if (j.op === 'mail') out = { ok: true };
    else out = { ok: false, error: 'unknown_op' };
    rs.writeHead(200, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(out));
  });
});
const BPORT = 9200 + Math.floor(Math.random() * 90);
await new Promise((r) => bridge.listen(BPORT, '127.0.0.1', r));
const BRIDGE = { url: `http://127.0.0.1:${BPORT}/`, secret: 'bridge-test' };

// ---- 3. the move ----
const postgres = (await import(pathToFileURL(path.join(ROOT, 'server/node_modules/postgres/src/index.js')).href)).default;
const asText = (x) => typeof x === 'string' ? x : JSON.stringify(x);
const sql = postgres(`postgres://postgres@127.0.0.1:${PGPORT}/postgres`, { max: 1, prepare: false, types: { jsonText: { to: 3802, from: [], serialize: asText, parse: (x) => x }, jsonText114: { to: 114, from: [], serialize: asText, parse: (x) => x } } });
const { importLive } = await import(pathToFileURL(path.join(ROOT, 'tools/import-live.mjs')).href);
const lines = [];
const t0 = Date.now();
const imp = await importLive({ sql, bridge: BRIDGE, log: (s) => lines.push(s) });
check(imp.ok && imp.report.every((r) => r[3]), 'every table imported and checked (rows + md5)');
const coreRows = imp.report.filter((r) => !/extra/.test(r[0])).reduce((n, r) => n + r[2], 0);
console.log(`import: ${imp.report.length} tables, ${coreRows} rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
// a second run replaces, never doubles
const imp2 = await importLive({ sql, bridge: BRIDGE, log: () => {} });
check(imp2.ok && JSON.stringify(imp2.report) === JSON.stringify(imp.report), 'running the import again gives the same tables');
// the way import.ps1 runs it: a check run saves what it read, then exactly that copy is imported
{
  const os = await import('node:os');
  const tmp = path.join(os.tmpdir(), 'bg-import-' + process.pid + '.json');
  const chk = await importLive({ sql, bridge: BRIDGE, dryRun: true, save: tmp, log: () => {} });
  const deadBridge = { url: 'http://127.0.0.1:9/', secret: 'x' };   // nothing listens: the import must not need it
  const fromCopy = await importLive({ sql, bridge: deadBridge, from: tmp, log: () => {} });
  check(chk.ok && fromCopy.ok && JSON.stringify(fromCopy.report) === JSON.stringify(imp.report), 'importing the saved copy gives the same tables, without the bridge');
  fs.unlinkSync(tmp);
}
// the order of the rows is the Sheet's (readSheet returns rows in sheet order, and lists show it)
let orderBad = [];
for (const t of tabNames) {
  if (!/^[a-z_]+$/.test(t) || !D.sheets[t]) continue;
  const want = []; const seen = new Map();
  for (const r of D.sheets[t]._rows.slice(1)) { if (!r[0]) continue; const id = String(r[0]); if (seen.has(id)) want[seen.get(id)] = null; seen.set(id, want.length); want.push(id); }
  let got;
  try { got = (await sql.unsafe('select id from app.' + t + ' order by seq')).map((r) => r.id); } catch (e) { continue; }
  if (JSON.stringify(want.filter(Boolean)) !== JSON.stringify(got)) orderBad.push(t + ' (' + want.filter(Boolean).slice(0, 3).join(',') + ' / ' + got.slice(0, 3).join(',') + ')');
}
check(!orderBad.length, 'rows keep the order of the Sheet: ' + orderBad.join('; '));
const [{ n: settingsN }] = await sql.unsafe('select count(*)::int as n from app.settings');
check(settingsN === Object.keys(D.scriptProps).filter((k) => !/^(SECRET|GRAPH_CLIENT_SECRET)$|^TXSEQ_/.test(k)).length, 'every script property but the secrets and counters is a setting (' + settingsN + ')');
const [{ n: secretsN }] = await sql.unsafe("select count(*)::int as n from app.settings where key in ('SECRET','GRAPH_CLIENT_SECRET')");
check(secretsN === 0, 'the secrets never reach the database');
await sql.end();

// ---- 4. the server on the moved data, and the same questions to both ----
const PORT = 8800 + Math.floor(Math.random() * 90);
const srv = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs')], {
  env: { ...process.env, DATABASE_URL: `postgres://postgres@127.0.0.1:${PGPORT}/postgres`, APP_SECRET: D.scriptProps.SECRET, PORT: String(PORT),
    MAIL_OFF: '1', CRON_OFF: '1', PG_POOL: '1', BRIDGE_SECRET: 'bridge-test', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'pipe'] });
let srvLog = ''; srv.stdout.on('data', (d) => { srvLog += d; }); srv.stderr.on('data', (d) => { srvLog += d; });
for (let i = 0; i < 300 && !/warm\b|warm-up failed/.test(srvLog); i++) await new Promise((r) => setTimeout(r, 200));
check(/warm\b/.test(srvLog), 'server warmed up on the moved data');

// the server runs doGet (the one-time jobs) when it starts; the Sheets backend does the same here
live.resetExecMemo_(); live.doGet({ parameter: {} }); live.resetExecMemo_();
// differences that come from the test harness, not from the move: the harness turns the purchases
// gate off (PURCHASE_GATE_FROM_ 2099), and a live answer's own clock
const VOLATILE = new Set(['token', '_ms', 'asOf']);
const strip = (o, action) => JSON.parse(JSON.stringify(o, (k, v) => VOLATILE.has(k) ? undefined
  : (k === 'items' && Array.isArray(v)) ? v.filter((x) => !x || x.kind !== 'purchases_due')
  : (k === 'total' && action === 'myPendingActions') ? undefined : v));
const users = D.sheets.users._rows.slice(1).map((r) => JSON.parse(r[1])).filter((u) => u.active !== false);
const byRole = {}; for (const u of users) if (!byRole[u.role] && (u.pass || u.iqamaId)) byRole[u.role] = u;
const QUESTIONS = ['bootstrap', 'listMeta', 'myPendingActions', 'listEntries', 'listHandoffs', 'getDashboardAll', 'getSalesReport',
  'collectionsData', 'getInventoryLive', 'missingEntryBranches', 'listAreaBulkBatches', 'listStockCounts', 'getReconciliation', 'listRiskItems'];
const times = [];
try {
  for (const role of Object.keys(byRole)) {
    const u = byRole[role];
    live.resetExecMemo_();
    const tok = live.issueToken_(u.id, u.tokenEpoch || 0);
    for (const action of QUESTIONS) {
      const body = { action, token: tok, dateFrom: '2026-01-01', dateTo: '2026-12-31' };
      live.resetExecMemo_();
      let a; try { a = live.route_(JSON.parse(JSON.stringify(body))); } catch (e) { a = { ok: false, error: String(e && e.message || e) }; }
      const t = Date.now();
      const r = await fetch(`http://127.0.0.1:${PORT}/`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
      const b = await r.json();
      times.push(Date.now() - t);
      const same = JSON.stringify(strip(a, action)) === JSON.stringify(strip(b, action));
      if (!same) {
        // name the first difference, so a failure says where to look
        const A = JSON.stringify(strip(a, action)), B = JSON.stringify(strip(b, action)); let i = 0; while (i < A.length && A[i] === B[i]) i++;
        check(false, `${role} ${action}: answers differ at ...${A.slice(Math.max(0, i - 80), i + 80)}\n   vs ...${B.slice(Math.max(0, i - 80), i + 80)}`);
      } else pass++;
    }
  }
} catch (e) { fail++; console.log('FAIL: threw ' + (e && e.stack || e)); }
finally { srv.kill(); bridge.close(); await pgs.stop(); await db.close(); }

times.sort((a, b) => a - b);
console.log(`compared ${Object.keys(byRole).length} roles x ${QUESTIONS.length} questions; server median ${times[times.length >> 1]} ms, slowest ${times[times.length - 1]} ms`);
if (fail) console.log('--- import ---\n' + lines.join('\n') + '\n--- server log ---\n' + srvLog.slice(-2000));
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
