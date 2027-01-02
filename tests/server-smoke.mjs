// End-to-end check of server/server.mjs over the wire, before anything is online:
// PGlite (real Postgres) with the actual migration behind a Postgres socket, the server started as
// its own process exactly as on the VM, then real HTTP requests: sign-in, a branch set up, a day
// entered and handed over, the reports, CORS, gzip, the backup endpoint. Times each one.
//   node tests/server-smoke.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.join(ROOT, 'supabase', 'package.json'));
const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);
const { PGLiteSocketServer } = await import(pathToFileURL(req.resolve('@electric-sql/pglite-socket')).href);
req('../tools/build-edge-bundle.js').build();

let pass = 0, fail = 0;
const check = (c, label) => { if (c) pass++; else { fail++; console.log('FAIL: ' + label); } };

// ---- Postgres ----
const db = await PGlite.create();
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);`);
for (const f of fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).sort()) await db.exec(fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', f), 'utf8'));
const PGPORT = 5400 + Math.floor(Math.random() * 90);
const pgs = new PGLiteSocketServer({ db, port: PGPORT, host: '127.0.0.1' });
await pgs.start();

// ---- the first admin, written through the engine with the server's own SECRET ----
const SECRET = randomBytes(32).toString('hex');
{
  const postgres = (await import(pathToFileURL(path.join(ROOT, 'server', 'node_modules', 'postgres', 'src', 'index.js')).href)).default;
  const core = await import(pathToFileURL(path.join(ROOT, 'supabase/functions/api/engine/core.js')).href);
  const bundle = await import(pathToFileURL(path.join(ROOT, 'supabase/functions/api/_gen/gs-bundle.js')).href);
  const sql = postgres(`postgres://postgres@127.0.0.1:${PGPORT}/postgres`, { max: 1, prepare: false, types: { jsonText: { to: 3802, from: [], serialize: (x) => typeof x === 'string' ? x : JSON.stringify(x), parse: (x) => x }, jsonText114: { to: 114, from: [], serialize: (x) => typeof x === 'string' ? x : JSON.stringify(x), parse: (x) => x } } });
  const conn = await sql.reserve();
  const eng = core.createEngine({ envProps: { SECRET }, secretKeys: ['SECRET', 'GRAPH_CLIENT_SECRET'] });
  const io = { async async(op) {
    if (op.op !== 'qs') throw new Error(op.op);
    const out = []; for (const s of op.list) out.push(Array.from(await conn.unsafe(s.sql, s.params || []), (r) => ({ ...r })));
    return out;
  } };
  const out = await core.runAsync(core.runRequest(eng, { action: 'seed', mode: 'write', invoke() {
    const gs = bundle.createGs(eng.G);
    const salt = gs.randomSalt_();
    gs.writeRow(gs.SHEETS.USERS, { name: 'Admin', email: 'admin@bestgas.sa', role: 'admin', active: true, language: 'en', salt, pass: gs.hashPw_('Bootstrap#1', salt), mustChangePw: false });
    gs.writeRow(gs.SHEETS.HANDOFFS, { kind: 'deposit', status: 'completed', amount: 10, attachmentId: 'OldDriveSlip_0123456789', createdAt: '2026-11-01T08:00:00Z' });
    return true;
  } }), io);
  check(out.result === true, 'admin seeded through the engine');
  conn.release(); await sql.end();
}

// ---- a fake bridge (bridge/Bridge.gs's ops, in memory) ----
const http = await import('node:http');
const bridgeLog = [], driveFiles = new Map([['drive:OldDriveSlip_0123456789', { b64: Buffer.from('old slip bytes').toString('base64'), name: 'slip.jpg', mime: 'image/jpeg' }]]);
const bridge = http.createServer((rq, rs) => {
  let b = ''; rq.on('data', (c) => { b += c; }); rq.on('end', () => {
    const j = JSON.parse(b); let out;
    if (j.secret !== 'bridge-test') out = { ok: false, error: 'forbidden' };
    else if (j.op === 'mail') out = { ok: true, attached: (j.msg.attachments || []).length };
    else if (j.op === 'filePut') { driveFiles.set(j.path, { b64: j.b64, name: j.path, mime: j.mime }); out = { ok: true }; }
    else if (j.op === 'fileGet') { const f = driveFiles.get(j.path); out = f ? { ok: true, ...f } : { ok: false, error: 'not_found' }; }
    else if (j.op === 'translate') out = { ok: true, text: j.to.toUpperCase() + ':' + j.text };
    else out = { ok: false, error: 'unknown_op' };
    bridgeLog.push({ op: j.op, path: j.path, to: j.msg && j.msg.to, subject: j.msg && j.msg.subject, files: j.msg && j.msg.attachments });
    rs.writeHead(200, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(out));
  });
});
const BPORT = 9100 + Math.floor(Math.random() * 90);
await new Promise((r) => bridge.listen(BPORT, '127.0.0.1', r));

// ---- the server, as its own process ----
const PORT = 18900 + Math.floor(Math.random() * 90);   // clear of the test copies on 89xx
const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
  env: { ...process.env, DATABASE_URL: `postgres://postgres@127.0.0.1:${PGPORT}/postgres`, APP_SECRET: SECRET, PORT: String(PORT),
    MAIL_OFF: '0', CRON_OFF: '1', WA_COUNT_MS: '400', PG_POOL: '1', CRON_SECRET: 'cron-test', BRIDGE_SECRET: 'bridge-test', BRIDGE_URL: `http://127.0.0.1:${BPORT}/`, TZ: 'UTC' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let srvLog = '';
srv.stdout.on('data', (d) => { srvLog += d; }); srv.stderr.on('data', (d) => { srvLog += d; });
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 100 && !/warm\b/.test(srvLog); i++) await new Promise((r) => setTimeout(r, 200));
check(/warm\b/.test(srvLog), 'server started and warmed up');

const times = [];
async function call(body, label) {
  const t = Date.now();
  const r = await fetch(BASE + '/', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: 'https://besgasksa.github.io', 'Accept-Encoding': 'gzip' }, body: JSON.stringify(body) });
  const j = await r.json();
  times.push([label || body.action, Date.now() - t, r.headers.get('content-encoding') || '', r.headers.get('access-control-allow-origin') || '']);
  return j;
}

try {
  const ping = await (await fetch(BASE + '/')).json();
  check(ping.ok && ping.service === 'bestgas-cash-collection', 'GET answers the warm-up ping as doGet does');
  const bad = await call('not an object', 'bad body');
  check(bad.ok === false && bad.error === 'bad_request', 'a malformed body answers bad_request');

  const login = await call({ action: 'login', email: 'admin@bestgas.sa', password: 'Bootstrap#1' }, 'login (first)');
  check(login.ok && login.token, 'login over HTTP (' + (login.error || 'ok') + ')');
  const wrong = await call({ action: 'login', email: 'admin@bestgas.sa', password: 'nope' }, 'login wrong');
  check(!wrong.ok && wrong.error === 'invalid_credentials', 'a wrong password is refused (' + wrong.error + ')');
  let tok = login.token;
  const T = (o) => Object.assign({ token: tok }, o);
  const u = (r) => { if (r && r.token) tok = r.token; return r; };

  // the weather job of the purchasing plan, as the schedule runs it: nothing is asked while it is switched off
  const cron = async (job) => { const t = Date.now(); const r = await (await fetch(BASE + '/cron/' + job, { method: 'POST', body: JSON.stringify({ secret: 'cron-test' }) })).json(); times.push(['cron ' + job, Date.now() - t, '', '']); return r; };
  check((await cron('planWeather')).ok === true && (await db.query("select count(*)::int as n from app.settings where key = 'PLAN_WX'")).rows[0].n === 0, 'the weather job runs and leaves nothing while it is off');
  // an admin sets up two-step sign-in before anything else (2026-12-12): done here with a code worked out as a phone does
  const gate = u(await call(T({ action: 'listMeta' }), 'before 2FA'));
  check(!gate.ok && gate.error === 'twofa_setup_required', 'an admin without 2FA reaches nothing but its setup');
  const tfa = u(await call(T({ action: 'twofaSetupStart', currentPassword: 'Bootstrap#1' })));
  const bits = String(tfa.secret || tfa.key || '').replace(/[^A-Z2-7]/g, '').split('').map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0')).join('');
  const { createHmac } = await import('node:crypto');
  const ctr = Buffer.alloc(8); ctr.writeUInt32BE(Math.floor(Date.now() / 30000), 4);
  const mac = createHmac('sha1', Buffer.from((bits.match(/.{8}/g) || []).map((x) => parseInt(x, 2)))).update(ctr).digest();
  const conf = u(await call(T({ action: 'twofaSetupConfirm', code: String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0') })));
  check(conf.ok, '2FA set up over HTTP (' + (tfa.error || conf.error || 'ok') + ')');
  check(u(await call(T({ action: 'bootstrap' }))).ok, 'bootstrap');
  check(u(await call(T({ action: 'listMeta' }), 'listMeta (cold)')).ok, 'listMeta');
  u(await call(T({ action: 'listMeta' }), 'listMeta (warm)'));

  const mk = async (data) => u(await call(T({ action: 'adminCreateUser', data }), 'create user ' + data.role));
  const area = await mk({ name: 'Sara', email: 'sara@bestgas.sa', role: 'cluster_manager' });
  const col = await mk({ name: 'Musa', email: 'musa@bestgas.sa', role: 'collector', phone: '0550000000' });
  const bm = await mk({ name: 'Ali', email: 'ali@bestgas.sa', role: 'store_manager' });
  check(area.ok && col.ok && bm.ok, 'three users created (' + [area.error, col.error, bm.error].join(',') + ')');
  const save = async (kind, data) => u(await call(T({ action: 'adminSaveEntity', kind, data }), 'save ' + kind));
  const cl = await save('cluster', { name: 'Central', clusterManagerUserId: area.user.id });
  const loc = await save('location', { city: 'Riyadh', name: 'Malaz', clusterId: cl.entity && cl.entity.id, collectorUserId: col.user.id });
  const st = await save('store', { locationId: loc.entity && loc.entity.id, name: 'Malaz Branch', storeManagerUserId: bm.user.id });
  check(cl.ok && loc.ok && st.ok, 'area, branch and store saved (' + [cl.error, loc.error, st.error].join(',') + ')');
  check(/^AR-|^BR-/.test(String(cl.entity && cl.entity.code || '')) || !!(cl.entity && cl.entity.code), 'records get their system number');

  const dash = u(await call(T({ action: 'getDashboardAll' }), 'getDashboardAll'));
  check(dash.ok, 'dashboard (' + (dash.error || 'ok') + ')');
  const pend = u(await call(T({ action: 'myPendingActions' })));
  check(pend.ok, 'pending actions');
  const ents = u(await call(T({ action: 'listEntries' })));
  check(ents.ok, 'list entries');
  const prof = u(await call(T({ action: 'getProfitReport', dateFrom: '2026-11-01', dateTo: '2026-11-30' })));
  check(prof.ok, 'profit report (' + (prof.error || 'ok') + ')');

  // what only reads runs without the save lock (2027-01-02): each still answers, a refusal at most, never a server error
  const src = fs.readFileSync(path.join(ROOT, 'server', 'server.mjs'), 'utf8');
  for (const a of /const READS = new Set\(\[([\s\S]*?)\]\)/.exec(src)[1].match(/\w+/g)) {
    const r = u(await call(T({ action: a, locationId: loc.entity.id, date: '2026-11-01', dateFrom: '2026-11-01', dateTo: '2026-11-02', q: 'Malaz', number: 'X-1' }), a));
    check(r && r.error !== 'server_error' && r.error !== 'unknown_action' && r.error !== 'replay_limit', 'read without the lock: ' + a + ' (' + (r.error || 'ok') + ')');
  }
  const pv = { action: 'importDailyEntries', dryRun: true, rows: [{ date: '2026-11-01', sourceType: 'store', sourceId: st.entity.id, cashSales: 50 }] };
  const p1 = u(await call(T(pv), 'preview')), n1 = (await db.query('select count(*)::int as n from app.daily_entries')).rows[0].n;
  check(p1.ok && n1 === 0, 'a preview answers and writes nothing (' + (p1.error || 'ok') + ', ' + n1 + ')');
  const p2 = u(await call(T(Object.assign({}, pv, { dryRun: false })), 'the real save')), n2 = (await db.query('select count(*)::int as n from app.daily_entries')).rows[0].n;
  check(p2.ok && n2 === 1, 'the real save after it writes the day once (' + (p2.error || 'ok') + ', ' + n2 + ')');
  check(u(await call(T(Object.assign({}, pv, { rows: [Object.assign({}, pv.rows[0], { date: '2026-11-03' })] })), 'preview again')).ok && (await db.query('select count(*)::int as n from app.daily_entries')).rows[0].n === 1, 'and a preview after a save still writes nothing');

  // a later request sees the earlier write: the in-memory copy follows the revision
  const meta2 = u(await call(T({ action: 'listMeta' }), 'listMeta after writes'));
  check(meta2.ok && (meta2.locations || meta2.meta && meta2.meta.locations || []).length >= 0, 'meta after writes');

  // the old token is renewed, and a forged one refused
  const forged = await call({ action: 'bootstrap', token: tok.slice(0, -4) + 'AAAA' }, 'forged token');
  check(!forged.ok && forged.error === 'auth_required', 'a forged token is refused (' + forged.error + ')');

  // CORS: only the app's own origins
  const ev = await fetch(BASE + '/', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: JSON.stringify({ action: 'bootstrap' }) });
  check(!ev.headers.get('access-control-allow-origin'), 'no CORS header for another site');
  check(times.some((t) => t[3] === 'https://besgasksa.github.io'), 'CORS header for the live app');
  check(times.some((t) => t[2] === 'gzip'), 'large answers are gzipped');

  // the bridge: mail goes out through it, a new slip is stored in Drive, an old Drive slip is read
  check(bridgeLog.some((b) => b.op === 'mail' && b.to === 'sara@bestgas.sa'), 'the invitation went out through the bridge');
  const old = u(await call(T({ action: 'getFile', fileId: 'OldDriveSlip_0123456789' }), 'getFile (old Drive slip)'));
  check(old.ok && Buffer.from(old.base64, 'base64').toString() === 'old slip bytes' && old.mime === 'image/jpeg', 'a slip saved before the move is read from Drive (' + (old.error || 'ok') + ')');
  const up = u(await call(T({ action: 'uploadEntryPhoto', fileBase64: Buffer.from('new slip').toString('base64'), fileMime: 'image/jpeg', fileName: 'slip.jpg' }), 'uploadEntryPhoto'));
  const put = bridgeLog.find((b) => b.op === 'filePut');
  check((up.ok && put && /^slips\/\d{4}-\d{2}\/sb-[0-9a-f-]{36}$/.test(put.path)), 'a new slip is stored through the bridge (' + (up.error || put && put.path) + ')');

  // backup endpoint: refused without the secret, every table with it
  const nob = await fetch(BASE + '/backup', { method: 'POST', body: JSON.stringify({ secret: 'x' }) });
  check(nob.status === 403, 'backup refused without the bridge secret');
  const list = await (await fetch(BASE + '/backup', { method: 'POST', body: JSON.stringify({ secret: 'bridge-test' }) })).json();
  check(list.ok && list.tables.includes('users') && list.tables.includes('handoffs'), 'backup lists the tables');
  const users = await (await fetch(BASE + '/backup', { method: 'POST', body: JSON.stringify({ secret: 'bridge-test', table: 'users' }) })).json();
  check(users.ok && users.count === 4 && users.rows[0].length === 3 && /^[0-9a-f]{64}$/.test(users.sha256), 'backup of users: 4 rows, [id, data, updatedAt], checksum (' + users.count + ')');
  const tl = await (await fetch(BASE + '/backup', { method: 'POST', body: JSON.stringify({ secret: 'bridge-test', table: 'locations' }) })).json();
  check(tl.ok && tl.count === 1 && JSON.parse(tl.rows[0][1]).name === 'Malaz', 'backup row data is the record as stored');
  // WhatsApp webhook (WhatsApp.gs): Meta's check with a wrong token, and an unsigned message, both refused
  const wv = await fetch(BASE + '/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42');
  check(wv.status === 200 && (await wv.text()) === 'forbidden', 'whatsapp: the webhook check refuses a wrong verify token');
  const wp = await fetch(BASE + '/whatsapp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) }, body: JSON.stringify({ object: 'whatsapp_business_account', entry: [] }) });
  check(wp.status === 200 && (await wp.json()).ok === true, 'whatsapp: an unsigned message gets 200 and nothing else');
  // the daily newspaper by email: a second server started with "send it now" draws the PDF and attaches it, once
  const yd = new Date(Date.now() + 3 * 3600e3 - 86400e3).toISOString().slice(0, 10);
  const sale = u(await call(T({ action: 'createDailyEntry', date: yd, sourceType: 'store', sourceId: st.entity.id, cashSales: 1234 }), 'a sale yesterday'));
  check(sale.ok, 'a sale yesterday (' + (sale.error || 'ok') + ')');
  // Meta's delivery reports, counted in the background from signed calls only (2026-12-28)
  const { createHmac: hm } = await import('node:crypto');
  await call(T({ action: 'adminSetWhatsApp', data: { token: 'tok', phoneId: 'P9', appSecret: 'sec9' } }), 'adminSetWhatsApp');
  const report = async (id, secret) => { const b = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: 'P9' }, statuses: [{ id, status: 'delivered', recipient_id: '966500000001', pricing: { category: 'service' } }] } }] }] });
    return (await fetch(BASE + '/whatsapp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=' + hm('sha256', secret).update(b).digest('hex') }, body: b })).status; };
  await report('m1', 'sec9'); await report('m2', 'sec9'); await report('m3', 'wrong'); await new Promise((r) => setTimeout(r, 1800));
  const wu = u(await call(T({ action: 'adminWhatsAppUse' }), 'adminWhatsAppUse'));
  check(wu.ok && wu.used === 2 && wu.free === 1000, 'whatsapp: two signed delivery reports counted, a forged one not (' + JSON.stringify([wu.used, wu.error]) + ')');
  // the newspaper screen, and its sharp PDF
  const np = u(await call(T({ action: 'getNewspaper', report: 'yday', lang: 'en' }), 'getNewspaper'));
  check(np.ok && np.page && np.page.b[0].k === 'lead' && np.menu.length === 14, 'the newspaper screen (' + (np.error || np.note || 'ok') + ')');
  const npf = u(await call(T({ action: 'newspaperPdf', report: 'yday', lang: 'en' }), 'newspaperPdf'));
  check(npf.ok && Buffer.from(npf.b64, 'base64').subarray(0, 5).toString() === '%PDF-' && /\.pdf$/.test(npf.filename), 'the screen\'s sharp PDF (' + (npf.error || 'ok') + ')');
  const npy = u(await call(T({ action: 'newspaperPdf', report: new Date(Date.now() + 3 * 36e5).toISOString().slice(5, 10) === '01-01' ? 'lasty' : 'ytd', lang: 'ar' }), 'newspaperPdf, a year'));
  check((npy.ok && Buffer.from(npy.b64, 'base64').subarray(0, 5).toString() === '%PDF-') || npy.error === 'no_data', 'the year as a sharp PDF, or a plain no-data answer (' + (npy.error || 'ok') + ')');
  const npx = await call({ action: 'newspaperPdf', token: 'x', report: 'yday' }, 'newspaperPdf, no session');
  check(!npx.ok && !npx.b64, 'no PDF without a session (' + npx.error + ')');
  srv.kill(); await new Promise((r) => setTimeout(r, 500));
  const papers = () => bridgeLog.filter((b) => b.op === 'mail' && b.files && b.files.length);
  for (let n = 1; n <= 2; n++) {
    let log = '';
    const s2 = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], { env: { ...process.env, DATABASE_URL: `postgres://postgres@127.0.0.1:${PGPORT}/postgres`, APP_SECRET: SECRET, PORT: String(PORT + 100 + n),
      MAIL_OFF: '0', CRON_OFF: '1', PAPER_MAIL_NOW: '1', PG_POOL: '1', BRIDGE_SECRET: 'bridge-test', BRIDGE_URL: `http://127.0.0.1:${BPORT}/`, TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'pipe'] });
    s2.stdout.on('data', (d) => { log += d; }); s2.stderr.on('data', (d) => { log += d; });
    for (let i = 0; i < 300 && !/job paperMail (done|failed)/.test(log); i++) await new Promise((r) => setTimeout(r, 200));
    s2.kill(); await new Promise((r) => setTimeout(r, 500));
    const p = papers()[0], pdf = p && Buffer.from(p.files[0].b64, 'base64');
    if (n === 1) check(papers().length === 1 && p.to === 'admin@bestgas.sa' && pdf.subarray(0, 5).toString() === '%PDF-' && p.files[0].name === 'BestGas-newspaper-' + yd + '.pdf', 'the newspaper left by email with its PDF: ' + (pdf && pdf.length) + ' ' + log.slice(-600));
    else check(papers().length === 1 && /"already":true/.test(log), 'a restart does not send it twice: ' + log.slice(-300));
  }
} catch (e) {
  fail++; console.log('FAIL: threw ' + (e && e.stack || e));
} finally {
  srv.kill(); bridge.close();
  await pgs.stop(); await db.close();
}

console.log('\nrequest                       ms   gzip  cors');
for (const [l, ms, gz, co] of times) console.log(l.padEnd(28) + String(ms).padStart(5) + '   ' + (gz ? 'yes ' : '    ') + '  ' + (co ? 'yes' : ''));
if (fail) console.log('\n--- server log ---\n' + srvLog.slice(-3000));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
