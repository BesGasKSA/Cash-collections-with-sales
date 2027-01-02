// An update nobody notices: requests and saves go on without a gap while a new server takes over from the old one.
// Run: node tests/changeover.mjs
import { createRequire } from 'node:module'; import { fork } from 'node:child_process'; import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path'; import fs from 'node:fs'; import net from 'node:net'; import http from 'node:http';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), req = createRequire(path.join(ROOT, 'supabase', 'package.json'));
const imp = (m) => import(pathToFileURL(req.resolve(m)).href), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { PGlite } = await imp('@electric-sql/pglite'), { PGLiteSocketServer } = await imp('@electric-sql/pglite-socket');
req('../tools/build-edge-bundle.js').build();
let pass = 0, fail = 0; const check = (c, l, g) => { if (c) pass++; else { fail++; console.log('FAIL: ' + l, g === undefined ? '' : JSON.stringify(g).slice(0, 400)); } };
const db = await PGlite.create();
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin; create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);`);
for (const f of fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).sort()) await db.exec(fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', f), 'utf8'));
const PGPORT = 5500 + Math.floor(Math.random() * 90), PORT = 18800 + Math.floor(Math.random() * 90);
await new PGLiteSocketServer({ db, port: PGPORT, host: '127.0.0.1', maxConnections: 30 }).start();
const URL_ = `postgres://postgres@127.0.0.1:${PGPORT}/postgres`, SECRET = 'test-'.repeat(8);
{ // the first admin
  const postgres = (await import(pathToFileURL(path.join(ROOT, 'server/node_modules/postgres/src/index.js')).href)).default, core = await import(pathToFileURL(path.join(ROOT, 'supabase/functions/api/engine/core.js')).href), bundle = await import(pathToFileURL(path.join(ROOT, 'supabase/functions/api/_gen/gs-bundle.js')).href);
  const sql = postgres(URL_, { max: 1, prepare: false, types: { jsonText: { to: 3802, from: [], serialize: (x) => typeof x === 'string' ? x : JSON.stringify(x), parse: (x) => x } } }), conn = await sql.reserve(), eng = core.createEngine({ envProps: { SECRET }, secretKeys: ['SECRET'] });
  await core.runAsync(core.runRequest(eng, { action: 'seed', mode: 'write', invoke() { const gs = bundle.createGs(eng.G), salt = gs.randomSalt_(); gs.writeRow(gs.SHEETS.USERS, { name: 'Admin', email: 'a@example.test', role: 'admin', active: true, language: 'en', salt, pass: gs.hashPw_('Bootstrap#1', salt) }); gs.writeRow(gs.SHEETS.USERS, { name: 'Area', email: 'm@example.test', role: 'cluster_manager', active: true, language: 'en', salt, pass: gs.hashPw_('Bootstrap#1', salt) }); } }), { async async(op) { const out = []; for (const s of op.list) out.push(Array.from(await conn.unsafe(s.sql, s.params || []), (r) => ({ ...r }))); return out; } });
  conn.release(); await sql.end();
}
let log = '';
function boot(extra) {
  const p = fork(path.join(ROOT, 'server', 'main.mjs'), [], { silent: true, env: { ...process.env, DATABASE_URL: URL_, APP_SECRET: SECRET, PORT: String(PORT), MAIL_OFF: '1', CRON_OFF: '1', PG_POOL: '2', TZ: 'UTC', ...extra } });
  p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; }); return p;
}
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await f()) return true; } catch { /* not yet */ } await sleep(100); } return false; };
// kept connections, as Caddy keeps them
const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
const ask = (method, p, body) => new Promise((ok, no) => { const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, agent, headers: { 'Content-Type': 'text/plain' } }, (s) => { let b = ''; s.on('data', (d) => { b += d; }); s.on('end', () => { try { ok(JSON.parse(b)); } catch { no(new Error('bad answer ' + s.statusCode)); } }); }); r.on('error', no); r.end(body && JSON.stringify(body)); });
const up = async () => (await ask('GET', '/health')).up;
const post = (b) => ask('POST', '/', b), count = (t) => (log.match(t) || []).length;

let main = boot({});
check(await until(() => /warm\b/.test(log), 30000), 'the server starts', log.slice(-600));
const u1 = await up(), tok = (await post({ action: 'login', email: 'm@example.test', password: 'Bootstrap#1' })).token; check(!!tok, 'sign-in');
let on = true, n = 0, saved = 0; const bad = [], ups = new Set(), slow = [];
const load = [0, 1, 2].map(async (k) => { while (on) { const t = Date.now(); try { if (k === 0) ups.add(await up()); else if (k === 1) { const r = await post({ action: 'whoami', token: tok }); if (!r.user) bad.push(r); } else { const r = await post({ action: 'createRiskItem', token: tok, title: 'T' + n, description: 'd', severity: 'low', type: 'risk' }); if (r.ok) saved++; else bad.push(r); } n++; } catch (e) { bad.push(String(e.message)); } slow.push(Date.now() - t); await sleep(15); } });
await sleep(800); main.send('reload'); main.send('reload');       // asked twice: one after the other, never two at once
check(await until(() => count(/taking over/g) === 2, 60000), 'two updates, one after the other', log.slice(-900));
await sleep(4500); on = false; await Promise.all(load);
check(bad.length === 0, 'not one request failed', bad.slice(0, 5)); check(ups.size === 3, 'three servers answered in turn', [...ups]);
const rows = Number((await db.query("select count(*)::int n from app.risk_items")).rows[0].n); check(rows === saved && saved > 10, 'every save is there once', [rows, saved]);
check(count(/in charge/g) === 2, 'the timetable moved each time', count(/in charge/g)); check(await until(() => count(/still finishing/g) >= 0 && !/did not start|not ready in time/.test(log), 100), 'no failure noted');
console.log(n + ' requests during two updates, slowest ' + Math.max(...slow) + ' ms');
// the one answering dies: another starts
await sleep(1500); const u2 = await up(), m = /pid (\d+)/.exec(log); void m;
main.send('stop'); check(await until(() => new Promise((ok) => { const s = net.connect(PORT, '127.0.0.1', () => { s.destroy(); ok(false); }); s.on('error', () => ok(true)); }), 30000), 'stop ends everything'); await sleep(500);
// a new version that does not come up in time leaves the old one answering
log = ''; main = boot({ READY_MS: '150' }); check(await until(() => /warm\b/.test(log), 30000), 'started again'); const u3 = await up(); check(u3 !== u2 && u1 !== u2, 'a fresh one'); await sleep(1500);
main.send('reload'); check(await until(() => /did not start/.test(log), 20000), 'the slow one is given up', log.slice(-500)); check(await up() === u3 && !!(await post({ action: 'whoami', token: tok })).user, 'and the old one still answers');
main.send('stop'); await until(() => main.exitCode !== null, 30000); check(main.exitCode === 0, 'clean end', main.exitCode);
if (fail) console.log(log.slice(-1500));
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
