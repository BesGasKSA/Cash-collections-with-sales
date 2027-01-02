// A test copy of the whole system on this computer: a throwaway Postgres in memory, the real server, the
// real client. Made-up names and figures only. It cannot reach the live system: the server gets no
// environment but what is written here (no live database, no keys, a file store in memory), mail and timers are off, and
// the client is served with this server's address in place of the live one (in what is sent, never in the file).
//   DE27_SEED=<private json> puts a copy of the master data (no passwords, emails or phones) in place of the made-up one
//   DE27_ROWS=<private json> then runs the owner's sheet through the real import, suggested answers only
//   DE27_LAN=<this computer's network address> lets the office network in: testers open the address printed and
//   pick who they are. With DE27_SEED (the owner asked for it, 27 Dec 2026) no iqama number is kept anywhere in the
//   copy, and only the full link, with its key, opens it
//   node tests/testcopy.mjs <client folder> [port]      then open http://localhost:<port>/
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), CLIENT = path.resolve(process.argv[2] || ROOT), PORT = Number(process.argv[3] || 8971), API = PORT + 1, PG = PORT + 2;
const LAN = process.env.DE27_LAN || '';
const KEY = process.env.DE27_SEED ? process.env.DE27_KEY || randomBytes(4).toString('hex') : '';
const req = createRequire(path.join(ROOT, 'supabase', 'package.json')), imp = (p) => import(pathToFileURL(p).href);
const { PGlite } = await imp(req.resolve('@electric-sql/pglite')), { PGLiteSocketServer } = await imp(req.resolve('@electric-sql/pglite-socket'));
req('../tools/build-edge-bundle.js').build();
const db = await PGlite.create();
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);`);
for (const f of fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).sort()) await db.exec(fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', f), 'utf8'));
await new PGLiteSocketServer({ db, port: PG, host: '127.0.0.1' }).start();
const SECRET = randomBytes(32).toString('hex'), URL_ = `postgres://postgres@127.0.0.1:${PG}/postgres`;

const postgres = (await imp(path.join(ROOT, 'server', 'node_modules', 'postgres', 'src', 'index.js'))).default;
const core = await imp(path.join(ROOT, 'supabase/functions/api/engine/core.js')), bundle = await imp(path.join(ROOT, 'supabase/functions/api/_gen/gs-bundle.js'));
const js = (to) => ({ to, from: [], serialize: (x) => typeof x === 'string' ? x : JSON.stringify(x), parse: (x) => x });
const sql = postgres(URL_, { max: 1, prepare: false, types: { jsonText: js(3802), jsonText114: js(114) } }), conn = await sql.reserve();
const eng = core.createEngine({ envProps: { SECRET }, secretKeys: ['SECRET', 'GRAPH_CLIENT_SECRET'] });
const io = { async async(op) { if (op.op !== 'qs') throw new Error(op.op); const out = []; for (const s of op.list) out.push(Array.from(await conn.unsafe(s.sql, s.params || []), (r) => ({ ...r }))); return out; } };
const run = (fn) => core.runAsync(core.runRequest(eng, { action: 'seed', mode: 'write', invoke() { return fn(bundle.createGs(eng.G)); } }), io);

// ---- made-up company: 6 cities, 10 areas, 7 managers, 35 branches, 92 cars ----
const CITIES = ['مدينة ألف', 'مدينة باء', 'مدينة جيم', 'مدينة دال', 'مدينة هاء', 'مدينة واو'], BR = ['بوابة النخيل', 'الساحة الشرقية', 'السوق القديم', 'طريق التل', 'الدائري الشمالي', 'الحديقة', 'المحطة', 'الميناء', 'المخيم', 'البستان'];
const FN = ['عادل', 'بلال', 'دانش', 'فارس', 'حامد', 'إقبال', 'جنيد', 'كريم', 'نعيم', 'سليم'], L3 = 'ابحدرسصطعقكلمنهوى';
const MGR = [0, 0, 0, 1, 1, 2, 3, 4, 5, 6], CARS = [14, 10, 4, 3, 2, 2, 3, 0, 6, 5, 4, 3, 2, 1, 0, 0, 3, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 3, 2, 2, 1, 1];
let IMPORT = null, WIPE = [];
const seeded = await run((gs) => {
  const S = gs.SHEETS, W = gs.writeRow, salt = gs.randomSalt_(), pass = gs.hashPw_('Bootstrap#1', salt), now = '2026-01-01T06:00:00Z';
  const U = (id, name, role) => W(S.USERS, { id, name, email: id + '@example.test', role, active: true, language: 'en', languageChosen: true, salt, pass, mustChangePw: false, createdAt: now, lastLoginAt: now });
  gs.setScriptProp_(gs.TX_FLAG_, now);
  if (!process.env.DE27_SEED) for (let i = 0; i < 7; i++) U('am' + i, 'مدير تجريبي ' + (i + 1), 'cluster_manager');
  if (!process.env.DE27_SEED) for (let i = 0; i < CARS.length; i++) U('bm' + i, 'مدير فرع ' + BR[i % 10] + (i > 9 ? ' ' + (1 + Math.floor(i / 10)) : ''), 'store_manager');
  U('dep', 'نائب تجريبي', 'deputy_operations_manager'); U('col', 'محصل تجريبي', 'collector'); U('acc', 'محاسب تجريبي', 'accountant'); U('adm', 'مسؤول تجريبي', 'admin');
  W(S.CONFIG, Object.assign({}, gs.readSheet(S.CONFIG)[0] || { id: 'config' }, { branchDayFrom: process.env.DE27_FROM || '2026-12-01', branchDayStores: true, purchasePlan: true, planWeather: true, vatRate: 0.15, areaManagerBulkUploadEnabled: true }));
  if (!process.env.DE27_SEED) MGR.forEach((m, i) => W(S.CLUSTERS, { id: 'A' + i, name: 'منطقة ' + (i + 1), clusterManagerUserId: 'am' + m, createdAt: now }));
  const P = [['iron', 'استبدال حديد', 37], ['wazfa', 'استبدال وذفة', 37], ['fiber', 'استبدال فايبر', 37], ['five', 'استبدال 5 كجم', 16.82, 1], ['icyl', 'أسطوانة حديد', 186, 1], ['hose', 'لي', 11], ['r50', 'منظم 50 مللي بار', 45, 1], ['r90', 'منظم 90 مللي بار', 55, 1], ['wcyl', 'أسطوانة وذفة فارغ', 409.89, 1], ['fcyl', 'أسطوانة فايبر 5 كجم فارغ', 340, 1]];
  // stock items, so the purchases of the day can be tried: made-up costs
  gs.setScriptProp_('STOCK_ITEMS_SETUP', '1'); gs.setScriptProp_('TX_NUMBERED_V1', '1'); gs.setScriptProp_(gs.INV_SETUP_FLAG_, 'yes');
  const SI = { iron: ['ST1', 'exchange'], icyl: ['ST1', 'sell_empty'], wazfa: ['ST2', 'exchange'], fiber: ['ST3', 'exchange'], five: ['ST4', 'exchange'], hose: ['ST5', 'unit'] };
  [['ST1', 'أسطوانة حديد'], ['ST2', 'أسطوانة وذفة'], ['ST3', 'أسطوانة فايبر'], ['ST4', 'أسطوانة 5 كجم']].forEach((x) => W(S.STOCK_ITEMS, { id: x[0], name: x[1], kind: 'cylinder', gasCost: 20, cylinderCost: 150, active: true, createdAt: now }));
  W(S.STOCK_ITEMS, { id: 'ST5', name: 'لي', kind: 'unit', unitCost: 5, active: true, createdAt: now });
  P.forEach((p) => W(S.PRODUCTS, Object.assign({ id: p[0], name: p[1], type: 'goods', unitPrice: p[2], priceLocked: !!p[3], active: true, createdAt: now }, SI[p[0]] ? { stockItemId: SI[p[0]][0], stockEffect: SI[p[0]][1] } : {})));
  W(S.CHANNELS, { id: 'SQ', name: 'سوق غاز', active: true, deliveryFees: { iron: 18, wazfa: 18, fiber: 18, five: 18 }, commissions: { iron: 6, wazfa: 6, fiber: 6, five: 6 } });
  [['X1', 'وقود سيارات'], ['X2', 'صيانة سيارات'], ['X3', 'ضيافة']].forEach((x) => W(S.EXPENSE_ITEMS, { id: x[0], name: x[1], active: true }));
  W(S.INCOME_ITEMS, { id: 'I1', name: 'سداد عميل', system: 'customer_payment', active: true });
  for (let i = 0; i < 40; i++) W(S.CUSTOMERS, { id: 'CU' + i, name: 'مطعم تجريبي ' + (i + 1), code: 'CUS-' + i, active: true, deliveryFees: {}, commissions: i % 3 ? {} : { iron: 2 }, prices: {} });
  let car = 0;
  if (process.env.DE27_SEED) {
    const d = JSON.parse(fs.readFileSync(process.env.DE27_SEED, 'utf8')), areas = [...new Set(d.locs.map((l) => l[5]))].sort((x, y) => x.localeCompare(y, 'ar'));
    areas.forEach((a, i) => { U('am' + i, 'مدير ' + a, 'cluster_manager'); W(S.CLUSTERS, { id: 'A' + i, name: a, clusterManagerUserId: 'am' + i, createdAt: now }); });
    d.users.forEach((u) => W(S.USERS, { id: u[0], code: u[1], name: u[2], iqamaId: u[3], role: u[4] === 'admin' ? 'finance' : u[4], active: u[5] === 'true', email: '', inviteStatus: 'accepted', createdAt: now }));
    d.locs.forEach((l, i) => { U('bm' + i, 'مدير فرع ' + l[2], 'store_manager'); W(S.LOCATIONS, { id: l[0], code: l[1], name: l[2], city: l[3], clusterId: 'A' + areas.indexOf(l[5]), collectorUserId: 'col', active: true, createdAt: now }); W(S.STORES, { id: l[6], name: l[2], locationId: l[0], storeManagerUserId: 'bm' + i, active: true, createdAt: now }); });
    d.cars.forEach((c) => W(S.CARS, { id: c[0], code: c[1], label: c[2], locationId: c[3], driverUserId: c[5], active: true, createdAt: now }));
    d.pos.forEach((p) => W(S.POS, { id: p[0], code: p[1], label: p[2], ownerType: p[3], ownerId: p[4], assignedUserId: p[5], holderIqama: p[7], posId: p[8], holderName: p[9], active: true }));
    if (process.env.DE27_ROWS) {
      // the owner's sheet, through the same plan and apply as the screen. Only answers the plan itself suggests: the rest stay open
      const rows = JSON.parse(fs.readFileSync(process.env.DE27_ROWS, 'utf8')), adm = { id: 'adm', role: 'admin', name: 'adm' }, picks = process.env.DE27_PICKS ? JSON.parse(fs.readFileSync(process.env.DE27_PICKS, 'utf8')) : {}; // DE27_PICKS: the owner's own answers
      let p; for (let n = 0; n < 6; n++) { gs.resetExecMemo_ && gs.resetExecMemo_(); p = gs.basePlan_({ rows, picks }); if (!p.ok) throw new Error('plan ' + p.error); let k = 0; p.items.forEach((i) => { if (i.action === 'ask' && i.suggest && !picks[i.askKey || i.key]) { picks[i.askKey || i.key] = i.suggest; k++; } }); if (!k) break; }
      const r = gs.actionBaseRecordsApply_({ rows, picks, sig: p.sig, fileName: 'sheet' }, adm);
      IMPORT = { ok: r.ok, error: r.error, changed: r.changed, created: r.created, refused: (r.failed || []).length, open: r.open };
    }
    // names, branches, plates and device numbers stay; iqama numbers do not
    const bare = (o) => JSON.parse(JSON.stringify(o, (k, v) => /iqama|^iq$|^staff$/i.test(k) ? undefined : typeof v === 'string' ? v.replace(/\b\d{10}\b/g, '') : v));
    if (gs.resetExecMemo_) gs.resetExecMemo_();
    for (const sh of [S.USERS, S.POS, S.CARS]) gs.readSheet(sh).forEach((o) => { const c = bare(o); for (const k of Object.keys(o)) if (!(k in c)) c[k] = null; W(sh, c); });
    WIPE = [S.BASE_BATCHES, S.AUDIT];
    return d.cars.length;
  }
  CARS.forEach((n, i) => {
    const l = 'L' + i;
    W(S.LOCATIONS, { id: l, name: BR[i % 10] + (i > 9 ? ' ' + (1 + Math.floor(i / 10)) : ''), city: CITIES[i % 6], clusterId: 'A' + (i % 10), collectorUserId: 'col', active: true, createdAt: now });
    W(S.STORES, { id: 'S' + i, name: 'متجر ' + (i + 1), locationId: l, storeManagerUserId: 'bm' + i, active: true, createdAt: now });
    for (let k = 0; k < n; k++, car++) {
      U('dr' + car, FN[car % 10] + ' تجريبي ' + (car + 1), 'driver');
      W(S.CARS, { id: 'C' + car, label: 'سيارة ' + (car + 1), plate: car % 4 === 3 ? undefined : (3107 + car * 37) + ' ' + [L3[car % 17], L3[(car * 3) % 17], L3[(car * 7 + 2) % 17]].join(' '), locationId: l, driverUserId: 'dr' + car, active: true, createdAt: now });
      W(S.POS, { id: 'P' + car, label: 'جهاز ' + car, ownerType: 'car', ownerId: 'C' + car, assignedUserId: 'dr' + car, posId: String(90000101 + car * 7), active: true });
    }
    for (let k = 0; k < 1 + i % 3; k++) W(S.POS, { id: 'PS' + i + '_' + k, label: 'جهاز متجر ' + i + '-' + k, ownerType: 'store', ownerId: 'S' + i, assignedUserId: 'bm' + i, posId: String(91000201 + i * 10 + k), active: true });
  });
  return car;
});
// thirty days of whole-branch days, as the live system holds them, written as rows
const day = (n) => new Date(Date.now() + 3 * 36e5 - n * 864e5).toISOString().slice(0, 10);
const hist = await run((gs) => { let n = 0; if (process.env.DE27_SEED) return 0; for (let d = 2; d < 32; d++) CARS.forEach((_, i) => [['iron', 60 + (i * 7 + d) % 40, i === 3 ? 45 : 37], ['wazfa', 12, 37], ['fiber', 8, 37], ['five', 5, 16.82], ['hose', 2, i % 5 ? 11 : 6]].forEach((x, k) => { gs.writeRow(gs.SHEETS.ENTRIES, { id: 'h' + d + '_' + i + '_' + k, date: day(d), sourceType: 'store', sourceId: 'S' + i, locationId: 'L' + i, enteredBy: 'am' + MGR[i % 10], createdAt: day(d) + 'T21:00:00Z', productId: x[0], qty: x[1], unitPrice: x[2], cashSales: Math.round(x[1] * x[2] * 100) / 100, submissionId: 'h' + d + '_' + i, consumedBy: 'old', creditFeeRule: 2, vatRate: 0.15 }); n++; })); return n; });
// and what the branches bought in those days, in lots of 35, nothing on a Friday: the purchasing plan reads it (made up)
if (!process.env.DE27_SEED) await run((gs) => { const wd = (n) => new Date(day(n) + 'T00:00Z').getUTCDay(), q = (i, d) => 60 + (i * 7 + d) % 40; CARS.forEach((_, i) => { const own = [0, 0, 0, 0]; for (let d = 31; d > 1; d--) { const sells = [q(i, d), 12, 8, 5]; if (wd(d) !== 5) sells.forEach((x, k) => { const need = x * (wd(d) === 4 ? 2.2 : 1.1) - own[k], b = Math.ceil(Math.max(0, need) / 35) * 35; if (b) { own[k] += b; gs.writeRow(gs.SHEETS.INV_MOVES, { id: 'b' + d + '_' + i + '_' + k, kind: 'purchase', state: 'full', stockItemId: 'ST' + (k + 1), qty: b, date: day(d), locationId: 'L' + i, by: 'am' + MGR[i % 10], createdAt: day(d) + 'T05:00:00Z' }); } }); sells.forEach((x, k) => { own[k] = Math.max(0, own[k] - x); }); } }); });
// made-up weather for the made-up cities: the service is not asked from here
if (!process.env.DE27_SEED) await run((gs) => { const all = {}; CITIES.forEach((c, i) => { const days = {}; for (let d = 40; d > -10; d--) { const t = Math.round((18 + i + 4 * Math.sin(d * 0.8) - (d < 1 ? 5 - i * 2 : 0)) * 10) / 10; days[day(d)] = d >= 3 ? { n: t, m: t - 1 } : { m: t - 1 }; } all[gs.planWxId_(c)] = { city: c, at: new Date().toISOString(), slope: i % 3 === 2 ? 0 : -0.006, learnedOn: 60, days }; }); gs.setScriptProp_('PLAN_WX', JSON.stringify(all)); });
const people = (await run((gs) => {
  const S = gs.SHEETS, cars = {}, L = {}; gs.readSheet(S.CARS).forEach((c) => { if (c.active !== false && c.sells !== false) cars[c.locationId] = (cars[c.locationId] || 0) + 1; }); gs.readSheet(S.LOCATIONS).forEach((l) => { L[l.id] = l; });
  const cl = gs.readSheet(S.CLUSTERS);
  return { am: [...new Set(cl.map((c) => c.clusterManagerUserId))].sort((a, b) => a.slice(2) - b.slice(2)).map((u) => { const mine = cl.filter((c) => c.clusterManagerUserId === u), ls = Object.values(L).filter((l) => mine.some((c) => c.id === l.clusterId)); return [u, mine.map((c) => c.name).join('، '), ls.length, ls.reduce((n, l) => n + (cars[l.id] || 0), 0)]; }),
    bm: gs.readSheet(S.STORES).map((s) => [s.storeManagerUserId, (L[s.locationId] || {}).name || '', 0, cars[s.locationId] || 0]).sort((a, b) => b[3] - a[3] || a[1].localeCompare(b[1], 'ar')) };
})).result;
// the import's own record and the audit trail quote the sheet: gone before anyone is let in
for (const t of WIPE) { await conn.unsafe('delete from app.extra_sheets where sheet = $1', [t]); if (t === 'audit') await conn.unsafe('delete from app.audit'); }
if (process.env.DE27_SEED) {
  // every table read through for any ID number of the two files: one left anywhere and nothing opens
  const ids = new Set(); const src = JSON.parse(fs.readFileSync(process.env.DE27_SEED, 'utf8')), sheet = process.env.DE27_ROWS ? JSON.parse(fs.readFileSync(process.env.DE27_ROWS, 'utf8')) : [];
  for (const v of [...src.users.map((u) => u[3]), ...src.pos.map((p) => p[7]), ...sheet.map((x) => x.iqama)]) if (String(v || '').trim().length > 5) ids.add(String(v).trim());
  let seen = 0, found = 0; for (const t of await conn.unsafe("select table_name n from information_schema.tables where table_schema = 'app'")) for (const r of await conn.unsafe('select x::text v from app.' + t.n + ' x')) { seen++; for (const x of ids) if (r.v.includes(x)) found++; }
  if (!ids.size || found) throw new Error('ID numbers left in the copy: ' + found + ' of ' + ids.size);
  console.log('checked', seen, 'rows for', ids.size, 'ID numbers: none left');
}
conn.release(); await sql.end();
if (IMPORT) console.log('sheet', JSON.stringify(IMPORT));
console.log('seeded', seeded.result, 'cars,', hist.result, 'past lines');

// slip photos live in memory: a stand-in for the file store, on this computer only
const files = new Map();
http.createServer((q, r) => { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => {
  const j = JSON.parse(b); let out = { ok: false, error: 'unknown_op' };
  if (j.op === 'filePut') { files.set(j.path, { b64: j.b64, name: j.path, mime: j.mime }); out = { ok: true }; }
  if (j.op === 'fileGet') out = files.has(j.path) ? { ok: true, ...files.get(j.path) } : { ok: false, error: 'not_found' };
  r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(out)); }); }).listen(PORT + 3, '127.0.0.1');
const keep = {}; for (const k of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP']) if (process.env[k]) keep[k] = process.env[k];
const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], { env: { ...keep, DATABASE_URL: URL_, APP_SECRET: SECRET, PORT: String(API), HOST: '127.0.0.1', MAIL_OFF: '1', CRON_OFF: '1', WARM_SCREENS: '0', PG_POOL: '1', BRIDGE_SECRET: 'local-only', BRIDGE_URL: `http://127.0.0.1:${PORT + 3}/`, TZ: 'UTC', ALLOWED_ORIGINS: 'http://localhost:' + PORT + (LAN ? ',http://' + LAN + ':' + PORT : '') }, stdio: ['ignore', 'inherit', 'inherit'] });
srv.on('exit', (c) => { console.log('server stopped', c); process.exit(1); });
// ---- the office test: who are you? one tap signs in as a made-up person ----
const real = !!process.env.DE27_SEED, cars_ = (n) => n === 0 ? ['store only', 'المتجر فقط'] : [n + (n === 1 ? ' car' : ' cars'), n + ' سيارة'];
// [id, group, name, detail in English, detail in Arabic]
const WHO = [...people.am.map((p, i) => [p[0], 'am', real ? p[1] : 'Area manager ' + (i + 1), p[2] + ' branches, ' + cars_(p[3])[0], p[2] + ' فروع، ' + cars_(p[3])[1]]),
  ['dep', 'hq', 'Deputy operations manager', 'approves each day', 'يعتمد كل يوم'], ['col', 'hq', 'Collector', 'receives and banks the cash', 'يستلم النقد ويودعه'],
  ...people.bm.map((p) => [p[0], 'bm', p[1], ...cars_(p[3])])];
const GROUPS = [['bm', 'Branch manager', 'مدير فرع'], ['am', 'Area manager', 'مدير منطقة'], ['hq', 'Deputy and collector', 'النائب والمحصل']];
const REPORT = `<script>(function(){function say(m){try{navigator.sendBeacon('/start/log',String(m).slice(0,600))}catch(e){}}addEventListener('error',function(e){say('error '+(e.message||(e.target&&(e.target.src||e.target.href)))+' '+(e.filename||'')+':'+(e.lineno||''))},true);addEventListener('unhandledrejection',function(e){say('rejection '+(e.reason&&(e.reason.stack||e.reason.message)||e.reason))});addEventListener('load',function(){say('opened '+location.pathname+' '+innerWidth+'x'+innerHeight)})})();</script>`;
const HEAD = REPORT + `<script>(function(){function go(){if(!localStorage.getItem('bgc_token')){clearInterval(i);location.replace('/start')}}var i=setInterval(go,700);go()})();</script><style>body::after{content:'TEST / تجربة';position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:99999;pointer-events:none;background:#8F5A0C;color:#fff;font:600 12px/1 system-ui;padding:4px 12px;border-radius:0 0 8px 8px}</style>`;
const h = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const START = () => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Best Gas test</title>${REPORT}<style>
*{box-sizing:border-box}body{margin:0;background:#F4F1E8;color:#1F2720;font:17px/1.5 "Segoe UI",system-ui,sans-serif}main{max-width:640px;margin:0 auto;padding:32px 18px 60px}h1{font-size:27px;font-weight:600;margin:0 0 6px;line-height:1.25}h2{font-size:19px;font-weight:600;margin:28px 0 6px;display:flex;justify-content:space-between;gap:12px}p{margin:0 0 8px;color:#5A635B}[lang=ar]{direction:rtl;text-align:right}
.lg{display:flex;gap:8px;margin:18px 0 0}.lg button{min-height:44px;padding:0 16px;border:1.5px solid #D9D4C7;background:#fff;color:inherit;border-radius:9px;font:inherit;cursor:pointer}.lg button[aria-pressed=true]{border-color:#4D6D51;background:#E5ECE5;font-weight:600}
input{width:100%;height:48px;border:1.5px solid #D9D4C7;border-radius:9px;background:#fff;color:inherit;font:inherit;padding:0 14px;margin:4px 0 6px}.w{display:block;width:100%;min-height:58px;padding:9px 14px;border:0;border-bottom:1px solid #D9D4C7;background:none;color:inherit;font:inherit;text-align:start;cursor:pointer}.w:hover{background:#E5ECE5}.w b{font-weight:600;display:block}.w small{display:flex;justify-content:space-between;gap:12px;color:#5A635B;font-size:14px}.w[hidden]{display:none}:focus-visible{outline:3px solid #4D6D51;outline-offset:2px}
.go{position:fixed;inset:auto 0 0 0;background:#2f4634;color:#fff;padding:16px 18px calc(18px + env(safe-area-inset-bottom))}.go[hidden]{display:none}.go div{max-width:640px;margin:0 auto}.go progress{width:100%;height:10px;accent-color:#F4F1E8}.e{color:#B42318;font-weight:600}</style></head><body><main>
<h1>Who are you testing as?</h1><p>${real ? 'This is a test copy with your branches, cars and POS numbers. The sales and cash are only for testing. Nothing reaches the live system and no message is sent.' : 'Everything here is made up. Nothing reaches the live system and no message is sent. Do not type real data.'}</p><p lang="ar">${real ? 'نسخة تجريبية بفروعكم وسياراتكم وأرقام أجهزتكم. المبيعات والنقد للتجربة فقط، ولا يصل شيء إلى النظام الفعلي ولا تُرسل أي رسالة.' : 'كل ما هنا تجريبي، ولا يصل شيء إلى النظام الفعلي. لا تكتب بيانات حقيقية.'}</p>
<div class="lg" role="group" aria-label="Language">${[['en', 'English'], ['ar', 'العربية'], ['ur', 'اردو']].map((x, i) => `<button type="button" data-l="${x[0]}" aria-pressed="${!i}">${x[1]}</button>`).join('')}</div><p class="e" role="alert"></p>
${GROUPS.map((g) => `<h2><span>${g[1]}</span><span lang="ar">${g[2]}</span></h2>${g[0] === 'bm' ? '<input type="search" aria-label="Find your branch" placeholder="Find your branch  ابحث عن فرعك">' : ''}${WHO.filter((w) => w[1] === g[0]).map((w) => `<button class="w" type="button" data-u="${w[0]}" data-g="${g[0]}"><b dir="auto">${h(w[2])}</b><small><span>${h(w[3])}</span><span lang="ar">${h(w[4])}</span></small></button>`).join('')}`).join('')}
</main><div class="go" role="status" hidden><div><span>Opening. The first time can take a minute on slow Wi-Fi. <span lang="ar">جارٍ الفتح، قد تستغرق أول مرة دقيقة.</span></span><progress max="1" value="0"></progress></div></div><script>var lang='en',q=function(s){return [].slice.call(document.querySelectorAll(s))};
q('[data-l]').forEach(function(b){b.onclick=function(){lang=b.dataset.l;q('[data-l]').forEach(function(x){x.setAttribute('aria-pressed',x===b)})}});
var f=document.querySelector('input');f.oninput=function(){var v=f.value.trim().toLowerCase();q('[data-g=bm]').forEach(function(b){b.hidden=v&&b.textContent.toLowerCase().indexOf(v)<0})};
var bar=document.querySelector('.go'),pr=document.querySelector('progress');
// the app is fetched here, with its progress shown, then opened from the phone's own copy
function app(){return fetch('/').then(function(r){if(!r.ok)throw 0;var n=+r.headers.get('X-Size')||1,got=0;if(!r.body||!r.body.getReader)return r.text();var rd=r.body.getReader();return (function next(){return rd.read().then(function(c){if(c.done)return;got+=c.value.length;pr.value=Math.min(1,got/n);return next()})})()})}
q('[data-u]').forEach(function(b){b.onclick=function(){q('.w').forEach(function(x){x.disabled=true});bar.hidden=false;document.querySelector('.e').textContent='';fetch('/start?u='+b.dataset.u+'&l='+lang,{method:'POST'}).then(function(r){return r.json()}).then(function(r){if(!r.ok)throw 0;localStorage.clear();sessionStorage.clear();localStorage.setItem('bgc_token',r.token);localStorage.setItem('bgc_user',JSON.stringify(r.user));localStorage.setItem('bgc_lastActive',String(Date.now()));localStorage.setItem('bgc_lang',lang);return app()}).then(function(){location.href='/'}).catch(function(){bar.hidden=true;document.querySelector('.e').textContent='The test copy did not answer. Try again in a moment.';scrollTo(0,0);q('.w').forEach(function(x){x.disabled=false})})}});</script></body></html>`;
const ask = (o) => fetch(`http://127.0.0.1:${API}/`, { method: 'POST', body: JSON.stringify(o) }).then((r) => r.json());
const signIn = async (id, lang) => { const j = await ask({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }); if (j.ok && ['en', 'ar', 'ur'].includes(lang)) { await ask({ action: 'setLanguage', token: j.token, language: lang, lang }); j.user.language = lang; } return j; };
let html = () => { const s = fs.readFileSync(path.join(CLIENT, 'index.html'), 'utf8'), a = /var DEFAULT_API_URL = '[^']*';/; if (!a.test(s)) throw new Error('no API address in the client'); return s.replace(a, `var DEFAULT_API_URL = location.origin + '/api';`).replace('<head>', () => '<head>' + (LAN || KEY ? HEAD : '')); };
const PAGE = { at: 0, raw: null, gz: null };
const page = () => { const at = fs.statSync(path.join(CLIENT, 'index.html')).mtimeMs; if (PAGE.at !== at) { PAGE.raw = Buffer.from(html()); PAGE.gz = gzipSync(PAGE.raw, { level: 9 }); PAGE.at = at; PAGE.tag = '"' + randomBytes(6).toString('hex') + '"'; } return PAGE; };
// who asked for what and whether all of it arrived: a phone that cannot open the page is found here, not guessed at
const LOG = process.env.DE27_LOG || '';
const note = (t) => { if (LOG) fs.appendFileSync(LOG, new Date().toISOString().slice(11, 19) + ' ' + t.replace(/[\r\n]+/g, ' ') + '\n'); };
const TYPES = { '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const web = http.createServer((q, r) => {
  const from = String(q.socket.remoteAddress).replace('::ffff:', ''), t0 = Date.now();
  let fin = false; r.on('finish', () => { fin = true; });
  r.on('close', () => note(`${from} ${q.method} ${q.url.split('?')[0]} ${r.statusCode} ${fin ? 'sent' : 'CUT'} ${Date.now() - t0}ms ${q.url === '/' || q.url.startsWith('/start') ? String(q.headers['user-agent'] || '').slice(0, 160) : ''}`));
  let u; try { u = decodeURIComponent(q.url.split('?')[0]); } catch (e) { r.writeHead(400); r.end(); return; }
  if (KEY && !['/version.json', '/manifest.webmanifest', '/favicon.ico'].includes(u)) {
    if (new URLSearchParams(q.url.split('?')[1] || '').get('k') === KEY) { r.writeHead(302, { 'Set-Cookie': 'de27=' + KEY + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=1209600', Location: '/start', 'Cache-Control': 'no-store' }); r.end(); return; }
    if (!new RegExp('(^|; )de27=' + KEY + '(;|$)').test(q.headers.cookie || '')) { r.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); r.end('<!DOCTYPE html><meta charset=utf-8><meta name=viewport content="width=device-width"><p style="font:18px system-ui;padding:24px">Open the full link you were sent, including the part after the question mark.<br><br><span dir=rtl>افتح الرابط كاملاً كما وصلك.</span></p>'); return; }
  }
  if ((LAN || KEY) && u === '/start') {
    if (q.method !== 'POST') { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); r.end(START()); return; }
    const sp = new URLSearchParams(q.url.split('?')[1] || ''), id = sp.get('u');
    (WHO.some((w) => w[0] === id) ? signIn(id, sp.get('l')) : Promise.resolve({ ok: false })).catch(() => ({ ok: false })).then((j) => { r.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); r.end(JSON.stringify(j)); }); return;
  }
  if (u === '/api') { const p = http.request({ host: '127.0.0.1', port: API, method: q.method, path: '/', headers: q.headers }, (a) => { r.writeHead(a.statusCode, a.headers); a.pipe(r); }); p.on('error', () => { r.writeHead(502); r.end(); }); q.pipe(p); return; }
  if ((LAN || KEY) && u === '/start/log' && q.method === 'POST') { let b = ''; q.on('data', (c) => { if (b.length < 1000) b += c; }); q.on('end', () => { note(from + ' SAYS ' + b.slice(0, 600)); r.writeHead(204); r.end(); }); return; }
  if (u === '/') { const p = page(), gz = /\bgzip\b/.test(q.headers['accept-encoding'] || ''); if (q.headers['if-none-match'] === p.tag) { r.writeHead(304, { ETag: p.tag, 'Cache-Control': 'private, no-cache' }); r.end(); return; } r.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-cache', ETag: p.tag, 'X-Size': p.raw.length, 'Content-Length': (gz ? p.gz : p.raw).length }, gz ? { 'Content-Encoding': 'gzip' } : {})); r.end(gz ? p.gz : p.raw); return; }
  const f = path.join(CLIENT, u); if (!f.startsWith(CLIENT + path.sep) || !TYPES[path.extname(f)] || !fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] }); fs.createReadStream(f).pipe(r);
});
web.keepAliveTimeout = 65000;
web.on('clientError', (e, sock) => { const b = e.rawPacket ? e.rawPacket.subarray(0, 3).toString('hex') : ''; note(sock.remoteAddress + ' BAD ' + e.code + (b.startsWith('1603') ? ' the phone tried https' : ' ' + b)); if (sock.writable) sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });
// DE27_LAN=any: follows this computer from one Wi-Fi to another. Only a home or office network address (and this
// computer itself) is answered, never a public address or a VPN, and never without the key.
const ANY = LAN === 'any';
if (ANY && !KEY) throw new Error('DE27_LAN=any needs DE27_KEY');
if (ANY) web.on('connection', (k) => { const at = String(k.localAddress || '').replace('::ffff:', ''); if (!/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(at)) k.destroy(); });
web.listen(PORT, ANY ? '0.0.0.0' : LAN || '127.0.0.1', () => console.log('test copy on http://' + (LAN || 'localhost') + ':' + PORT + '/' + (KEY ? '?k=' + KEY : '') + '  sign in as am0@example.test (3 areas), am1, dep, col'));
