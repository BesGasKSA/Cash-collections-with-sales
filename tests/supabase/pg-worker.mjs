// Runs PGlite (real Postgres compiled to WebAssembly) on a worker thread so the synchronous
// test harness can wait for it with Atomics.wait. One PGlite instance per harness context,
// each cloned from a template that already has the migration applied.
import { workerData, parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(path.join(workerData.supabaseDir, 'package.json'));
const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite')).href);
const int32 = new Int32Array(workerData.sab);
const port = workerData.port;
const dbs = new Map();
let template = null, nextId = 1;

// what Supabase provides and PGlite does not: the API roles and the storage schema
const PLATFORM = `
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
`;

async function getTemplate() {
  if (template) return template;
  const t = await PGlite.create();
  await t.exec(PLATFORM);
  for (const f of workerData.migrations) await t.exec(fs.readFileSync(f, 'utf8'));
  template = t;
  return t;
}

function plain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  return v;
}

async function handle(msg) {
  if (msg.t === 'open') {
    const t = await getTemplate();
    const db = await t.clone();
    const id = nextId++; dbs.set(id, db);
    return { id };
  }
  const db = dbs.get(msg.id);
  if (msg.t === 'close') { if (db) { await db.close(); dbs.delete(msg.id); } return {}; }
  if (msg.t === 'qs') {
    const out = [];
    for (const s of msg.list) {
      const r = await db.query(s.sql, s.params || []);
      out.push(r.rows.map((row) => { const o = {}; for (const k of Object.keys(row)) o[k] = plain(row[k]); return o; }));
    }
    return { rows: out };
  }
  if (msg.t === 'exec') { await db.exec(msg.sql); return {}; }
  throw new Error('unknown op ' + msg.t);
}

port.on('message', async (msg) => {
  let reply;
  try { reply = { ok: true, v: await handle(msg) }; }
  catch (e) { reply = { ok: false, error: String(e && e.message || e), code: e && e.code }; }
  port.postMessage(reply);
  Atomics.store(int32, 0, 1);
  Atomics.notify(int32, 0);
});
parentPort.postMessage('ready');
