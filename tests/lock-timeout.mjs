// A request whose wait for the lock times out must leave its connection clean. Run: node tests/lock-timeout.mjs
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const req = createRequire(new URL('../supabase/package.json', import.meta.url));
const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);
import * as core from '../supabase/functions/api/engine/core.js';
const db = new PGlite(); let broken = true, log = [], pass = 0, fail = 0;
const ok = (c, l, g) => { if (c) pass++; else { fail++; console.log('FAIL: ' + l, g); } };
// one pooled connection; as on the server, the statements after the failed one are refused by Postgres
const conn = { async async(op) { if (op.op !== 'qs') throw new Error('op ' + op.op); let bad = null; const out = [];
  for (const s of op.list) { let sql = s.sql; log.push(sql.slice(0, 30));
    if (/^(begin|start|commit|rollback)/i.test(sql)) { try { await db.exec(sql); } catch (e) { bad = bad || e; } out.push([]); continue; }
    if (broken && /advisory/.test(sql)) sql = 'select 1/0'; else if (!/advisory/.test(sql)) sql = 'select 1 as x';
    try { out.push((await db.query(sql)).rows); } catch (e) { bad = bad || e; out.push([]); } }
  if (bad) throw bad; return out; } };
const eng = core.createEngine({ envProps: { SECRET: 'x' }, secretKeys: ['SECRET'], console });
const run = () => core.runAsync(core.runRequest(eng, { action: 'x', mode: 'write', invoke: () => 1 }), conn);
let e1 = ''; try { await run(); } catch (e) { e1 = String(e.message); }
ok(/zero/.test(e1), 'the first request reports its own error', e1);
ok(/^rollback/i.test(log[log.length - 1]), 'and is undone', log);
let clean = true; try { await db.query('select 1'); } catch (e) { clean = String(e.message); }
ok(clean === true, 'the connection works for the next request', clean);
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
