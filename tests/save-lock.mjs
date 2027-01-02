// What only reads takes no save lock, and a photo is stored before the lock is taken. Run: node tests/save-lock.mjs
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.join(ROOT, 'supabase', 'package.json'));
const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);
import * as core from '../supabase/functions/api/engine/core.js';
let pass = 0, fail = 0; const ok = (c, l, g) => { if (c) pass++; else { fail++; console.log('FAIL: ' + l, g === undefined ? '' : JSON.stringify(g)); } };
const db = await PGlite.create();
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);`);
for (const f of fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).sort()) await db.exec(fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', f), 'utf8'));
let log = [], held = false, putFails = false;
const io = { async async(op) {
  if (op.op === 'filePut') { log.push('put' + (held ? ' LOCKED' : '')); if (putFails) throw new Error('drive_down'); return true; }
  if (op.op === 'fetch') { log.push('fetch'); return op.reqs.map(() => ({ code: 200, body: 'x', headers: {} })); }
  if (op.op !== 'qs') throw new Error('op ' + op.op);
  const out = [];
  for (const s of op.list) {
    if (/advisory/.test(s.sql)) { held = true; log.push('lock'); }
    if (/^(commit|rollback)/i.test(s.sql)) { held = false; log.push(s.sql.slice(0, 8)); }
    out.push((await db.query(s.sql, s.params || [])).rows);
  }
  return out; } };
const eng = core.createEngine({ envProps: { SECRET: 'x' }, secretKeys: ['SECRET'], console });
const run = (action, mode, invoke) => { log = []; return core.runAsync(core.runRequest(eng, { action, mode, invoke }), io); };
const save = (bytes, extra) => () => {
  const d = eng.G.DriveApp.getFolderById('x'), f = d.createFile(eng.G.Utilities.newBlob(bytes, 'image/png', 's.png'));
  if (extra) extra(d);
  eng.G.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('entry_photos').appendRow([f.getId(), JSON.stringify({ id: f.getId() }), '']);
  eng.G.UrlFetchApp.fetch('https://example.test/');
  return f.getId();
};
const r1 = await run('up', 'write', save([1, 2, 3]));
ok(!log.includes('put LOCKED') && log.filter((x) => x === 'put').length === 1, 'the photo is stored once, without the lock', log);
ok(log.filter((x) => x === 'fetch').length === 1, 'an outside call is not made twice', log);
ok(log[log.length - 1] === 'commit', 'then saved', log);
const rows = (await db.query('select id, path, size from app.files')).rows, ph = (await db.query('select id from app.entry_photos')).rows;
ok(rows.length === 1 && rows[0].id === r1.result && ph.length === 1 && ph[0].id === r1.result && rows[0].size === 3, 'one file, one row, the id given to the person', { rows, ph, r: r1.result });
// two equal photos in one request are two files
await run('up2', 'write', save([9, 9], (d) => d.createFile(eng.G.Utilities.newBlob([9, 9], 'image/png', 't.png'))));
ok((await db.query('select id from app.files')).rows.length === 3 && log.filter((x) => x === 'put').length === 2, 'two equal photos are two files', log);
// Drive refuses: nothing is saved and the connection is clean
putFails = true; let err = ''; try { await run('up', 'write', save([5])); } catch (e) { err = e.message; } putFails = false;
ok(err === 'drive_down' && (await db.query('select id from app.files')).rows.length === 3 && !held, 'Drive down: an error, nothing saved, no lock left', { err, log });
await run('up', 'write', save([6])); ok(log[log.length - 1] === 'commit', 'and the next one works', log);
// a read that turns out to write starts again with the lock
const w = await run('sneaky', 'read', () => { eng.G.PropertiesService.getScriptProperties().setProperty('K', '1'); return 1; });
ok(w.mode === 'write' && log.includes('lock') && (await db.query("select value from app.settings where key='K'")).rows[0].value === '1', 'a read that writes takes the lock by itself', log);
const once = async (writes) => (await run('odd', 'read', () => { if (writes) eng.G.PropertiesService.getScriptProperties().setProperty('K', '2'); return 1; })).mode;
ok(await once(true) === 'write' && await once(false) === 'read', 'a read that wrote once goes back to reading without the lock');
await once(true); await once(true); ok(await once(false) === 'write', 'one that keeps writing starts with the lock');
// the server's list: every name is a real action, and none of them locks or saves in its own line of route_
const srv = fs.readFileSync(path.join(ROOT, 'server/server.mjs'), 'utf8'), gs = fs.readFileSync(path.join(ROOT, 'Code.gs'), 'utf8');
const names = (/const READS = new Set\(\[([\s\S]*?)\]\)/.exec(srv) || [])[1].match(/\w+/g), prev = (/const PREVIEWS = new Set\(\[([\s\S]*?)\]\)/.exec(srv) || [])[1].match(/\w+/g);
for (const n of names) { const m = new RegExp("^\\s+" + n + ": function \\(\\) \\{(.*)$", 'm').exec(gs) || new RegExp("action === '" + n + "'(.*)").exec(gs); ok(m && !/withCashLock_|withMeta_/.test(m[1]), 'a real, read-only action: ' + n, m && m[1]); }
for (const n of prev) ok(new RegExp(n + ': function[^\n]*dryRun_\\(req\\)').test(gs), 'a preview the .gs code runs without the lock: ' + n);
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
