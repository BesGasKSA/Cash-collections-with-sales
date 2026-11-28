/**
 * Runs tests/run.js, unchanged, against the Supabase port: './stub-harness' is swapped for
 * stub-harness-supabase.js before run.js loads it. Then the checks that only make sense for
 * the port (SQL hygiene, the migration's lock-down, generated files in sync).
 *   node tests/run-supabase.js            (run under TZ=UTC too: the Edge runs in UTC)
 */
var path = require('path');
var fs = require('fs');
var Module = require('module');

var t0 = Date.now();
var real = path.join(__dirname, 'stub-harness.js');
var port = require('./stub-harness-supabase.js');
require.cache[require.resolve(real)] = { id: real, filename: real, loaded: true, exports: port };

// run.js prints "N passed, M failed" and sets process.exitCode on failure; capture its totals
var origLog = console.log, summary = null;
console.log = function (s) { if (typeof s === 'string' && /^\d+ passed, \d+ failed$/.test(s.trim())) summary = s.trim(); origLog.apply(console, arguments); };
var runErr = null, exitCode = null, realExit = process.exit;
// run.js ends with process.exit(): hold it until the port's own checks have run
process.exit = function (c) { exitCode = c; throw { __exit: true }; };
try { require('./run.js'); } catch (e) { if (!(e && e.__exit)) runErr = e; }
process.exit = realExit;
console.log = origLog;
var st = port.STATS;
console.log('\n[supabase port] run.js: ' + (summary || 'no summary (crashed?)') + ' in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
console.log('[supabase port] requests ' + st.requests + ' (read-only ' + st.readRequests + '), attempts ' + st.attempts + ', replays ' + st.replays +
  ', read->write restarts ' + st.restarts + ', ambient flushes ' + st.ambientFlushes);
if (runErr) { console.log('run.js threw: ' + (runErr && runErr.stack || runErr)); process.exitCode = 1; }

// ---------- port-only checks ----------
var pass = 0, fail = 0;
function check(c, label) { if (c) pass++; else { fail++; console.log('FAIL: ' + label); } }

// 1. no string-built SQL: every statement lives in statements.js as a literal
var ENGINE = path.join(__dirname, '..', 'supabase', 'functions', 'api');
function walk(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap(function (e) { var p = path.join(d, e.name); return e.isDirectory() ? (e.name === '_gen' ? [] : walk(p)) : [p]; }); }
var SQL_WORD = /\b(select|insert|update|delete|create|alter|drop|grant|revoke|truncate)\b[\s\S]{0,40}\b(from|into|set|table|on|schema|where)\b/i;
walk(ENGINE).filter(function (f) { return /\.(js|ts|mjs)$/.test(f) && !/statements\.js$/.test(f); }).forEach(function (f) {
  var src = fs.readFileSync(f, 'utf8');
  // strings and template literals that read like SQL
  var lits = src.match(/`[^`]*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g) || [];
  var bad = lits.filter(function (l) { return SQL_WORD.test(l); });
  check(bad.length === 0, 'no SQL text outside statements.js: ' + path.relative(ENGINE, f) + ' ' + bad.slice(0, 2).join(' | '));
  check(!/\.unsafe\(\s*[^C\s]/.test(src.replace(/\.unsafe\(\s*(s|st|stmt)\.sql/g, '.unsafe(C')), 'postgres unsafe() only ever gets a statement from statements.js: ' + path.relative(ENGINE, f));
});
var stmts = require('../supabase/functions/api/engine/statements.js');
function eachSql(o, fn) { Object.keys(o).forEach(function (k) { if (typeof o[k] === 'string') fn(o[k], k); else eachSql(o[k], fn); }); }
eachSql({ c: stmts.COMMON, t: stmts.TABLE }, function (sql, k) {
  check(!/\$\{|' *\+|\+ *'/.test(sql), 'statement ' + k + ' is a constant');
  check(/^(begin|commit|rollback|set local role app_backend|select|insert|update|delete|with)\b/.test(sql), 'statement ' + k + ' is one of the allowed kinds');
});

// 2. generated files match the .gs sources
var gen = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'gen-supabase-sql.js'), '--check'], { encoding: 'utf8' });
check(gen.status === 0, 'migration and statements.js are up to date with SHEETS (' + (gen.stderr || '').trim() + ')');

// 3. the migration locks the schema down (checked in Postgres itself)
var db = require('./supabase/sync-pg.js').openDb();
var r = db.qs([
  { sql: "select count(*)::int as n from pg_tables where schemaname = 'app'" },
  { sql: "select count(*)::int as n from pg_tables where schemaname = 'app' and not rowsecurity" },
  { sql: "select count(*)::int as n from pg_policies where schemaname = 'app' and (roles && array['anon','authenticated','public']::name[])" },
  { sql: "select count(*)::int as n from information_schema.role_table_grants where table_schema = 'app' and grantee in ('anon','authenticated','PUBLIC')" },
  { sql: "select has_schema_privilege('anon', 'app', 'usage') as a, has_schema_privilege('authenticated', 'app', 'usage') as b" },
  { sql: "select count(*)::int as n from information_schema.routine_privileges where routine_schema = 'app' and grantee in ('anon','authenticated','PUBLIC')" },
  { sql: "select public, file_size_limit from storage.buckets where id = 'deposit-slips'" }
]);
check(r[0][0].n >= 43, 'every sheet and support table exists (' + r[0][0].n + ')');
check(r[1][0].n === 0, 'RLS is on for every table in schema app');
check(r[2][0].n === 0, 'no policy names anon, authenticated or public');
check(r[3][0].n === 0, 'no table grant to anon, authenticated or public');
check(r[4][0].a === false && r[4][0].b === false, 'anon and authenticated cannot even use schema app');
check(r[5][0].n === 0, 'no function grant to anon, authenticated or public');
check(r[6][0] && r[6][0].public === false && Number(r[6][0].file_size_limit) === 10485760, 'the slips bucket is private with a 10 MB limit');
// anon really is refused
var refused = false;
try { db.qs([{ sql: 'begin' }, { sql: 'set local role anon' }, { sql: 'select count(*) from app.users' }]); } catch (e) { refused = /permission denied/.test(e.message); }
try { db.qs([{ sql: 'rollback' }]); } catch (e) {}
check(refused, 'a query as anon is refused by Postgres');
// settings refuses the two secrets
var secretRefused = false;
try { db.qs([{ sql: "insert into app.settings (key, value) values ('SECRET', 'x')" }]); } catch (e) { secretRefused = /check/i.test(e.message); }
check(secretRefused, 'app.settings refuses the SECRET key');
// tx counters only go up; tx_next is atomic and increments
var tn = db.qs([{ sql: "select app.tx_next('DAY', 2026) as a" }, { sql: "select app.tx_next('DAY', 2026) as b" }]);
check(Number(tn[0][0].a) === 1 && Number(tn[1][0].b) === 2, 'tx_next numbers 1, 2 for a new prefix and year');
var down = false;
try { db.qs([{ sql: "update app.tx_counters set n = 1 where prefix = 'DAY' and year = 2026" }]); } catch (e) { down = /cannot go down/.test(e.message); }
check(down, 'a transaction counter cannot go down');
db.close();

console.log('[supabase port] port-only checks: ' + pass + ' passed, ' + fail + ' failed');
if (fail || exitCode) process.exitCode = 1;
