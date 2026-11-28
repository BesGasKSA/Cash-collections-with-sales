import { PGlite } from '@electric-sql/pglite';
const t=Date.now(); const db = await PGlite.create();
console.log('init ms', Date.now()-t, (await db.query('select version()')).rows[0]);
await db.exec(`create table t(id text primary key, raw text, d jsonb generated always as (raw::jsonb) stored, seq bigint generated always as identity);`);
await db.query(`insert into t(id, raw) select x.id, x.raw from rows from (jsonb_to_recordset($1::jsonb) as (id text, raw text)) with ordinality as x(id, raw, ord) order by ord`, [JSON.stringify([{id:'b',raw:'{"z":1,"a":2}'},{id:'a',raw:'{}'}])]);
console.log((await db.query('select id, raw, d::text, seq from t order by seq')).rows);
const t2=Date.now(); const c = await db.clone(); console.log('clone ms', Date.now()-t2, (await c.query('select count(*) from t')).rows);
