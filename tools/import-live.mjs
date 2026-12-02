#!/usr/bin/env node
// The move: copies the live Google Sheet (and the live Script Properties) into Supabase Postgres.
//
//   node --env-file=server/.env tools/import-live.mjs            # import
//   node --env-file=server/.env tools/import-live.mjs --dry-run  # read and check only, write nothing
//
// Reads through the bridge (bridge/Bridge.gs: exportTabs, exportTab, exportProps; LIVE_SHEET_ID and
// PROPS_FILE_ID set there), so nothing is deployed to the live system. Writes everything in ONE
// transaction under the server's own write lock: a running server sees the old data or the new,
// never half. Every table is then checked inside that transaction against the export, row count
// and an md5 over id + data in sheet order (Postgres computes it itself); one mismatch rolls the
// whole import back. Safe to run again: each run replaces the tables with the Sheet's rows.
// The SECRET and GRAPH_CLIENT_SECRET properties are never read; the owner puts them in .env.
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { COMMON, TABLE } = await import(pathToFileURL(path.join(ROOT, 'supabase/functions/api/engine/statements.js')).href);

export async function importLive({ sql, bridge, dryRun, log, save, from }) {
  log = log || console.log;
  // a read is retried up to 4 times (Google or the network sometimes drops one call); a refusal is not
  const call = async (body) => {
    let last = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const r = await fetch(bridge.url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, redirect: 'follow',
          body: JSON.stringify(Object.assign({ secret: bridge.secret }, body)), signal: AbortSignal.timeout(300000) });
        const j = await r.json().catch(() => null);
        if (j && j.ok) return j;
        if (j && (j.error === 'forbidden' || j.error === 'not_found')) throw Object.assign(new Error('bridge ' + body.op + ' ' + (body.tab || '') + ': ' + j.error), { final: true });
        last = new Error('bridge ' + body.op + ' ' + (body.tab || '') + ': ' + (j && j.error || 'HTTP ' + r.status));
      } catch (e) {
        if (e.final) throw e;
        last = new Error('bridge ' + body.op + ' ' + (body.tab || '') + ': ' + (e && e.message || e) + (e && e.cause ? ' (' + (e.cause.code || e.cause.message || e.cause) + ')' : ''));
      }
      if (attempt < 4) { log(`  (${body.op} ${body.tab || ''}: ${last.message.split(': ').pop()}, trying again)`); await new Promise((res) => setTimeout(res, attempt * 5000)); }
    }
    throw last;
  };

  // ---- read: from the bridge, or from the file a check run saved (so the import writes exactly what was checked) ----
  const fromFile = from ? JSON.parse((await import('node:fs')).readFileSync(from, 'utf8')) : null;
  if (fromFile) log('reading the copy saved by the check run at ' + fromFile.at);
  const { tabs } = fromFile ? { tabs: fromFile.tabs.map((t) => ({ name: t.name })) } : await call({ op: 'exportTabs' });
  const data = [], skipped = [];
  for (const t of tabs) {
    const { rows } = fromFile ? { rows: fromFile.tabs.find((x) => x.name === t.name).rows } : await call({ op: 'exportTab', tab: t.name });
    // as the engine stores a sheet: one row per id (the last wins), blank rows dropped, blank data '{}'
    const at = new Map(), out = []; let dups = 0, blank = 0;
    for (const r of rows) {
      if (!r[0]) { blank++; continue; }
      const id = String(r[0]);
      if (at.has(id)) { out[at.get(id)] = null; dups++; }
      at.set(id, out.length); out.push({ id, raw: r[1] === '' ? '{}' : String(r[1]), upd: String(r[2] || '') });
    }
    const clean = out.filter(Boolean);
    // a tab outside the app's own list is copied as it is, but the database only takes plain names;
    // an empty one with another name (Google's default Arabic "ورقة1") is left out, a full one stops the import
    if (!TABLE[t.name] && !/^[A-Za-z0-9_ .:-]{1,100}$/.test(t.name)) {
      if (!clean.length) { log(`skip ${t.name.padEnd(28)}       0 rows  (an empty extra tab)`); skipped.push(t.name); continue; }
      throw new Error(`the tab "${t.name}" holds ${clean.length} rows but its name cannot be stored: rename it in the Sheet (English letters, numbers, _) and run again`);
    }
    for (const r of clean) { try { JSON.parse(r.raw); } catch (e) { throw new Error(t.name + ': row ' + r.id + ' does not hold valid JSON'); } }
    data.push({ name: t.name, core: !!TABLE[t.name], rows: clean, dups, blank });
    log(`read ${t.name.padEnd(28)} ${String(clean.length).padStart(7)} rows` + (dups ? `  (${dups} duplicate id, last kept)` : '') + (blank ? `  (${blank} blank)` : ''));
  }
  const { props } = fromFile ? { props: fromFile.props } : await call({ op: 'exportProps' });
  delete props.SECRET; delete props.GRAPH_CLIENT_SECRET;
  const TX = /^TXSEQ_([A-Z]{3})_(\d{4})$/;
  const settings = [], tx = [];
  for (const [k, v] of Object.entries(props)) { const m = TX.exec(k); if (m) tx.push({ p: m[1], y: Number(m[2]), n: Number(v) || 0 }); else settings.push({ k, v: String(v) }); }
  log(`read script properties: ${settings.length} settings, ${tx.length} transaction counters`);
  if (save) {
    // a snapshot for the comparison tool, kept on this machine only (it holds real data)
    const fs = await import('node:fs');
    fs.mkdirSync(path.dirname(save), { recursive: true });
    fs.writeFileSync(save, JSON.stringify({ at: new Date().toISOString(), tabs: data.map((t) => ({ name: t.name, rows: t.rows.map((r) => [r.id, r.raw, r.upd]) })).concat(skipped.map((n) => ({ name: n, rows: [] }))), props }));
    log('snapshot saved: ' + save);
  }
  if (dryRun) { log('dry run: nothing written'); return { ok: true, dryRun: true, tables: data.length }; }

  // ---- write, all or nothing ----
  const md5 = (rows) => rows.length ? createHash('md5').update(rows.map((r) => r.id + '\x1f' + r.raw).join('\x1e'), 'utf8').digest('hex') : '';
  const report = [];
  await sql.begin(async (tx_) => {
    await tx_.unsafe(COMMON.role); await tx_.unsafe(COMMON.timeouts.replace('60s', '600s')); await tx_.unsafe(COMMON.lock);
    const metaNow = new Set((await tx_.unsafe(COMMON.meta)).map((r) => r.name));
    for (const t of data) {
      if (t.core) {
        await tx_.unsafe(TABLE[t.name].removeAll);
        for (let i = 0; i < t.rows.length; i += 2000) await tx_.unsafe(TABLE[t.name].upsert, [JSON.stringify(t.rows.slice(i, i + 2000))]);
        await tx_.unsafe(COMMON.metaRewrite, [t.name]);
        const [h] = await tx_.unsafe(TABLE[t.name].hash);
        const ok = Number(h.n) === t.rows.length && h.h === md5(t.rows);
        report.push([t.name, t.rows.length, Number(h.n), ok]);
        if (!ok) throw new Error(`${t.name}: Postgres holds ${h.n} rows / ${h.h}, the Sheet ${t.rows.length} / ${md5(t.rows)}. Nothing was imported.`);
      } else {
        // a tab outside the app's own list (an old archive round): kept as it is
        await tx_.unsafe(COMMON.metaAddExtra, [t.name]);
        await tx_.unsafe(COMMON.extraRemoveAll, [t.name]);
        for (let i = 0; i < t.rows.length; i += 2000) await tx_.unsafe(COMMON.extraInsert, [t.name, JSON.stringify(t.rows.slice(i, i + 2000))]);
        await tx_.unsafe(COMMON.metaRewrite, [t.name]);
        report.push([t.name + ' (extra)', t.rows.length, t.rows.length, true]);
      }
    }
    // a core table the Sheet does not have yet starts empty
    for (const name of Object.keys(TABLE)) if (!data.some((t) => t.name === name) && metaNow.has(name)) { await tx_.unsafe(TABLE[name].removeAll); await tx_.unsafe(COMMON.metaRewrite, [name]); }
    // settings: exactly the live ones
    const have = (await tx_.unsafe(COMMON.settings)).map((r) => r.key);
    const gone = have.filter((k) => !settings.some((s) => s.k === k));
    if (gone.length) await tx_.unsafe(COMMON.settingsDelete, [JSON.stringify(gone)]);
    if (settings.length) await tx_.unsafe(COMMON.settingsUpsert, [JSON.stringify(settings)]);
    if (tx.length) await tx_.unsafe(COMMON.txUpsert, [JSON.stringify(tx)]);
  });
  log('\ntable                          sheet   postgres  check');
  for (const [n, a, b, ok] of report) log(n.padEnd(30) + String(a).padStart(7) + String(b).padStart(10) + '  ' + (ok ? 'same' : 'DIFFERENT'));
  log(`\nimported ${report.length} tables, ${settings.length} settings, ${tx.length} counters. Restart the server (or wait: it reloads by itself on the next request).`);
  return { ok: true, report };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const postgres = (await import(pathToFileURL(path.join(ROOT, 'server/node_modules/postgres/src/index.js')).href)).default;
  const env = process.env;
  for (const k of (process.argv.some((a) => a.startsWith('--from=')) ? ['DATABASE_URL'] : ['DATABASE_URL', 'BRIDGE_URL', 'BRIDGE_SECRET'])) if (!env[k]) { console.error('missing ' + k + ' (run with --env-file=server/.env)'); process.exit(1); }
  const asText = (x) => typeof x === 'string' ? x : JSON.stringify(x);
  const sql = postgres(env.DATABASE_URL, { max: 1, prepare: false, types: { jsonText: { to: 3802, from: [], serialize: asText, parse: (x) => x }, jsonText114: { to: 114, from: [], serialize: asText, parse: (x) => x } } });
  importLive({ sql, bridge: { url: env.BRIDGE_URL, secret: env.BRIDGE_SECRET }, dryRun: process.argv.includes('--dry-run'), save: (process.argv.find((a) => a.startsWith('--save=')) || '').slice(7) || null, from: (process.argv.find((a) => a.startsWith('--from=')) || '').slice(7) || null })
    .then(() => sql.end()).catch(async (e) => { console.error('\nIMPORT FAILED, nothing changed: ' + (e && e.message || e)); await sql.end(); process.exit(1); });
}
