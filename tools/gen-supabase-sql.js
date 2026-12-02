#!/usr/bin/env node
/**
 * Generates, from the SHEETS list in Code.gs:
 *   supabase/migrations/20261109120000_init.sql          (schema app, one table per sheet)
 *   supabase/functions/api/engine/statements.js            (every SQL statement the backend runs,
 *                                                            as constant text with $n parameters)
 * Run it again whenever a sheet is added to SHEETS; tests/run-supabase.js fails if the
 * committed files no longer match what this script would write.
 *
 * Why generated: the backend reads and writes 38 tables whose names are only known from
 * SHEETS. Building "select ... from app." + name at run time would be string-built SQL.
 * Instead every statement for every table is written out here, once, as a literal, and
 * the backend picks one by table name from a frozen object (an unknown name has no entry).
 */
var fs = require('fs');
var path = require('path');

var ROOT = path.join(__dirname, '..');
var MIGRATION = path.join(ROOT, 'supabase', 'migrations', '20261109120000_init.sql');
var STATEMENTS = path.join(ROOT, 'supabase', 'functions', 'api', 'engine', 'statements.js');

function sheetsFromCode() {
  var src = fs.readFileSync(path.join(ROOT, 'Code.gs'), 'utf8');
  var m = /var SHEETS = (\{[\s\S]*?\n\});/.exec(src);
  if (!m) throw new Error('SHEETS not found in Code.gs');
  // the literal only holds string values and comments
  return (new Function('return ' + m[1]))();
}

// Generated columns for the filters the code applies most (counted in Collection.gs /
// Inventory.gs: e.locationId 45x, h.status 99x, h.kind 48x, m.date 46x ...). They are not
// used by the request path (which keeps a whole-table snapshot per isolate) but by reports,
// the shadow compare and the next phase (normalising the hottest tables).
var HOT = {
  users: [['email_lc', "lower(nullif(btrim(raw::jsonb ->> 'email'), ''))"], ['role', "raw::jsonb ->> 'role'"]],
  daily_entries: [['entry_date', "raw::jsonb ->> 'date'"], ['location_id', "raw::jsonb ->> 'locationId'"],
    ['source_type', "raw::jsonb ->> 'sourceType'"], ['source_id', "raw::jsonb ->> 'sourceId'"],
    ['submission_id', "raw::jsonb ->> 'submissionId'"], ['entered_by', "raw::jsonb ->> 'enteredBy'"]],
  handoffs: [['kind', "raw::jsonb ->> 'kind'"], ['status', "raw::jsonb ->> 'status'"],
    ['from_user_id', "raw::jsonb ->> 'fromUserId'"], ['to_user_id', "raw::jsonb ->> 'toUserId'"],
    ['cluster_id', "raw::jsonb ->> 'clusterId'"], ['location_id', "raw::jsonb ->> 'locationId'"],
    ['created_at_txt', "raw::jsonb ->> 'createdAt'"]],
  audit: [['action', "raw::jsonb ->> 'action'"], ['user_id', "raw::jsonb ->> 'userId'"], ['at_txt', "raw::jsonb ->> 'at'"]],
  inventory_moves: [['move_date', "raw::jsonb ->> 'date'"], ['location_id', "raw::jsonb ->> 'locationId'"], ['kind', "raw::jsonb ->> 'kind'"]],
  stock_counts: [['location_id', "raw::jsonb ->> 'locationId'"], ['status', "raw::jsonb ->> 'status'"], ['count_date', "raw::jsonb ->> 'date'"]],
  purchase_days: [['location_id', "raw::jsonb ->> 'locationId'"], ['day', "raw::jsonb ->> 'date'"]],
  customer_payments: [['customer_id', "raw::jsonb ->> 'customerId'"], ['pay_date', "raw::jsonb ->> 'date'"]],
  sales_invoices: [['customer_id', "raw::jsonb ->> 'customerId'"], ['inv_date', "raw::jsonb ->> 'date'"]],
  push_tokens: [['user_id', "raw::jsonb ->> 'userId'"]]
};

function ident(n) {
  if (!/^[a-z][a-z0-9_]*$/.test(n)) throw new Error('unexpected sheet name: ' + n);
  return n;
}

function tableDdl(name) {
  var t = 'app.' + ident(name);
  var cols = [
    '  id text primary key check (id <> \'\')',
    '  -- column B of the sheet, kept byte for byte (key order, number spelling) so every',
    '  -- answer is identical to the Apps Script one; data is the queryable copy',
    '  raw text not null check (raw <> \'\')',
    '  data jsonb generated always as (raw::jsonb) stored not null',
    '  -- column C: the ISO text the code wrote; updated_at is the database\'s own clock',
    '  updated_text text not null default \'\'',
    '  updated_at timestamptz not null default now()',
    '  -- the sheet\'s row order (rows are read in the order they were written)',
    '  seq bigint generated always as identity',
    '  rev bigint not null default nextval(\'app.rev_seq\')'
  ];
  (HOT[name] || []).forEach(function (c) { cols.push('  ' + c[0] + ' text generated always as (' + c[1] + ') stored'); });
  var out = ['create table ' + t + ' (', cols.join(',\n').replace(/,\n  --/g, ',\n  --').replace(/(--[^\n]*),\n/g, '$1\n'), ');'];
  out.push('create unique index ' + name + '_seq_idx on ' + t + ' (seq);');
  out.push('create index ' + name + '_rev_idx on ' + t + ' (rev);');
  (HOT[name] || []).forEach(function (c) {
    if (name === 'users' && c[0] === 'email_lc') out.push('create unique index users_email_lc_idx on ' + t + ' (email_lc) where email_lc is not null;');
    else out.push('create index ' + name + '_' + c[0] + '_idx on ' + t + ' (' + c[0] + ');');
  });
  out.push('alter table ' + t + ' enable row level security;');
  out.push('create policy backend_all on ' + t + ' for all to app_backend using (true) with check (true);');
  return out.join('\n');
}

function migration(sheets) {
  var names = Object.keys(sheets).map(function (k) { return sheets[k]; });
  var parts = [];
  parts.push([
    '-- Best Gas cash collection: the Google Sheet as Postgres (generated by tools/gen-supabase-sql.js).',
    '-- One table per entry of SHEETS in Code.gs, each holding the sheet\'s rows [id, JSON, updatedAt].',
    '-- Schema app is NOT in the Data API\'s exposed schemas: only the Edge Function reaches it, as',
    '-- role app_backend (SET LOCAL ROLE at the start of each transaction). anon / authenticated get',
    '-- nothing: no grants, no policies, RLS on everywhere.',
    '',
    'create schema if not exists app;',
    '',
    '-- the role the backend works as; it cannot log in, the function switches to it',
    'do $$ begin',
    '  if not exists (select 1 from pg_roles where rolname = \'app_backend\') then create role app_backend nologin noinherit; end if;',
    'end $$;',
    'grant app_backend to postgres;',
    '',
    'revoke all on schema app from public;',
    'do $$ begin',
    '  if exists (select 1 from pg_roles where rolname = \'anon\') then execute \'revoke all on schema app from anon\'; end if;',
    '  if exists (select 1 from pg_roles where rolname = \'authenticated\') then execute \'revoke all on schema app from authenticated\'; end if;',
    'end $$;',
    'grant usage on schema app to app_backend;',
    '',
    '-- every write takes the next value; a snapshot that holds rev N only needs rows with rev > N',
    'create sequence app.rev_seq;',
    '',
    '-- one row per sheet (and per extra tab the archive creates): rev moves on every write,',
    '-- gen on a whole-table rewrite (a delta is then not enough), tomb_floor when old tombstones go',
    'create table app.sheet_meta (',
    '  name text primary key check (name ~ \'^[A-Za-z0-9_ .:-]{1,100}$\'),',
    '  kind text not null default \'table\' check (kind in (\'table\', \'extra\')),',
    '  rev bigint not null default 0,',
    '  gen bigint not null default 1,',
    '  tomb_floor bigint not null default 0',
    ');',
    '',
    '-- deleted rows, so a cached snapshot can catch up without reloading the table',
    'create table app.tombstones (',
    '  sheet text not null,',
    '  id text not null,',
    '  rev bigint not null,',
    '  primary key (sheet, rev, id)',
    ');',
    '',
    '-- tabs that are not in SHEETS: the archive renames a movement tab to <name>_archive_<stamp>',
    'create table app.extra_sheets (',
    '  sheet text not null references app.sheet_meta(name) on delete cascade,',
    '  seq bigint generated always as identity,',
    '  id text not null,',
    '  raw text not null,',
    '  updated_text text not null default \'\',',
    '  rev bigint not null default nextval(\'app.rev_seq\'),',
    '  primary key (sheet, seq)',
    ');',
    'create index extra_sheets_rev_idx on app.extra_sheets (sheet, rev);',
    '',
    '-- Script Properties. Two keys never live here: SECRET (token and password HMAC key) and',
    '-- GRAPH_CLIENT_SECRET come from the function\'s secrets only.',
    'create table app.settings (',
    '  key text primary key check (key <> \'\' and key not in (\'SECRET\', \'GRAPH_CLIENT_SECRET\')),',
    '  value text not null,',
    '  updated_at timestamptz not null default now()',
    ');',
    '',
    '-- the part of CacheService every instance must share: sign-in lockouts and failure counts,',
    '-- the forgot-password throttles, push registration limits (Code.gs noteFail_/checkLock_ ...).',
    '-- Everything else CacheService holds (sheet copies, cached answers) stays in each isolate.',
    'create table app.kv_cache (',
    '  key text primary key,',
    '  value text not null check (length(value) <= 4096),',
    '  expires_at timestamptz not null',
    ');',
    'create index kv_cache_expires_idx on app.kv_cache (expires_at);',
    '',
    '-- transaction numbers PREFIX-YEAR-NNNNNN (Code.gs txNext_). The request path allocates them under',
    '-- the global advisory lock and saves the counter with the request; tx_next() is the atomic form',
    '-- for anything that runs outside that lock. A counter only ever moves up.',
    'create table app.tx_counters (',
    '  prefix text not null check (prefix ~ \'^[A-Z]{3}$\'),',
    '  year int not null check (year between 2000 and 2999),',
    '  n bigint not null check (n >= 0),',
    '  primary key (prefix, year)',
    ');',
    'create or replace function app.tx_next(p_prefix text, p_year int) returns bigint',
    'language sql security invoker set search_path = \'\' as $$',
    '  insert into app.tx_counters as c (prefix, year, n) values (p_prefix, p_year, 1)',
    '  on conflict (prefix, year) do update set n = c.n + 1',
    '  returning n;',
    '$$;',
    'create or replace function app.tx_counter_guard() returns trigger',
    'language plpgsql security invoker set search_path = \'\' as $$',
    'begin',
    '  if new.n < old.n then raise exception \'tx counter % % cannot go down (% -> %)\', new.prefix, new.year, old.n, new.n; end if;',
    '  return new;',
    'end $$;',
    'create trigger tx_counters_up before update on app.tx_counters for each row execute function app.tx_counter_guard();',
    '',
    '-- deposit slips and photos (was DriveApp). Bytes in Storage bucket deposit-slips (private),',
    '-- metadata here. A file copied from Drive keeps its Drive id, so old records still open.',
    'create table app.files (',
    '  id text primary key,',
    '  bucket text not null default \'deposit-slips\' check (bucket = \'deposit-slips\'),',
    '  path text not null unique,',
    '  name text not null default \'\',',
    '  mime text not null check (mime ~ \'^(image/(jpeg|png|webp|gif|heic|heif)|application/pdf|application/octet-stream)$\'),',
    '  size int not null check (size between 1 and 10485760),',
    '  sha256 text not null check (sha256 ~ \'^[0-9a-f]{64}$\'),',
    '  source text not null default \'upload\' check (source in (\'upload\', \'drive_backfill\')),',
    '  created_at timestamptz not null default now()',
    ');',
    '',
    '-- rejected or suspicious requests the edge layer sees before the app code runs',
    '-- (bad origin, oversized body, bad cron secret); the app\'s own audit sheet keeps the rest',
    'create table app.security_events (',
    '  id bigint generated always as identity primary key,',
    '  at timestamptz not null default now(),',
    '  kind text not null check (length(kind) <= 60),',
    '  detail text not null default \'\' check (length(detail) <= 500)',
    ');',
    'create index security_events_at_idx on app.security_events (at);'
  ].join('\n'));

  parts.push('-- ---------- one table per sheet ----------');
  names.forEach(function (n) { parts.push(tableDdl(n)); });

  parts.push([
    '-- ---------- meta rows, RLS, grants ----------',
    'insert into app.sheet_meta (name) values',
    names.map(function (n) { return '  (\'' + n + '\')'; }).join(',\n'),
    'on conflict (name) do nothing;',
    '',
    'do $$ declare t text; begin',
    '  foreach t in array array[\'sheet_meta\', \'tombstones\', \'extra_sheets\', \'settings\', \'kv_cache\', \'tx_counters\', \'files\', \'security_events\'] loop',
    '    execute format(\'alter table app.%I enable row level security\', t);',
    '    execute format(\'create policy backend_all on app.%I for all to app_backend using (true) with check (true)\', t);',
    '  end loop;',
    'end $$;',
    '',
    'revoke all on all tables in schema app from public;',
    'revoke all on all sequences in schema app from public;',
    'revoke all on all functions in schema app from public;',
    'do $$ begin',
    '  if exists (select 1 from pg_roles where rolname = \'anon\') then',
    '    execute \'revoke all on all tables in schema app from anon\';',
    '    execute \'revoke all on all sequences in schema app from anon\';',
    '    execute \'revoke all on all functions in schema app from anon\';',
    '    execute \'alter default privileges in schema app revoke all on tables from anon\';',
    '    execute \'alter default privileges in schema app revoke all on functions from anon\';',
    '  end if;',
    '  if exists (select 1 from pg_roles where rolname = \'authenticated\') then',
    '    execute \'revoke all on all tables in schema app from authenticated\';',
    '    execute \'revoke all on all sequences in schema app from authenticated\';',
    '    execute \'revoke all on all functions in schema app from authenticated\';',
    '    execute \'alter default privileges in schema app revoke all on tables from authenticated\';',
    '    execute \'alter default privileges in schema app revoke all on functions from authenticated\';',
    '  end if;',
    'end $$;',
    'alter default privileges in schema app revoke all on tables from public;',
    'alter default privileges in schema app revoke all on functions from public;',
    '',
    'grant select, insert, update, delete on all tables in schema app to app_backend;',
    'grant usage, select on all sequences in schema app to app_backend;',
    'grant execute on function app.tx_next(text, int) to app_backend;',
    '',
    '-- ---------- Storage: one private bucket, photo and PDF types, 10 MB ----------',
    'do $$ begin',
    '  if exists (select 1 from information_schema.tables where table_schema = \'storage\' and table_name = \'buckets\') then',
    '    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)',
    '    values (\'deposit-slips\', \'deposit-slips\', false, 10485760,',
    '            array[\'image/jpeg\', \'image/png\', \'image/webp\', \'image/gif\', \'image/heic\', \'image/heif\', \'application/pdf\', \'application/octet-stream\'])',
    '    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;',
    '  end if;',
    'end $$;',
    ''
  ].join('\n'));
  return parts.join('\n\n');
}

// ---------- statements ----------
function statements(sheets) {
  var names = Object.keys(sheets).map(function (k) { return sheets[k]; });
  var per = {};
  names.forEach(function (n) {
    var t = 'app.' + ident(n);
    per[n] = {
      // "order by seq" would name the output column, the text cast, and sort row 100 before row 74:
      // the table's own column is named (found moving tests/run.js's Sheet, 2026-12-02)
      loadAll: 'select x.id, x.raw, x.updated_text, x.seq::text as seq, x.rev::text as rev from ' + t + ' as x order by x.seq',
      loadDelta: 'select x.id, x.raw, x.updated_text, x.seq::text as seq, x.rev::text as rev from ' + t + ' as x where x.rev > $1::bigint order by x.seq',
      // $1: JSON array of {id, raw, upd} in the order the rows appear in the sheet
      upsert: 'insert into ' + t + ' as t (id, raw, updated_text) ' +
        'select x.id, x.raw, x.upd from rows from (jsonb_to_recordset($1::jsonb) as (id text, raw text, upd text)) with ordinality as x(id, raw, upd, ord) order by x.ord ' +
        'on conflict (id) do update set raw = excluded.raw, updated_text = excluded.updated_text, updated_at = now(), rev = nextval(\'app.rev_seq\')',
      // $1: JSON array of ids
      remove: 'delete from ' + t + ' where id in (select jsonb_array_elements_text($1::jsonb))',
      removeAll: 'delete from ' + t,
      count: 'select count(*)::int as n from ' + t,
      hash: 'select count(*)::int as n, coalesce(md5(string_agg(id || chr(31) || raw, chr(30) order by seq)), \'\') as h from ' + t
    };
  });
  var common = {
    begin: 'begin',
    beginRead: 'begin isolation level repeatable read read only',
    commit: 'commit',
    rollback: 'rollback',
    role: 'set local role app_backend',
    timeouts: 'select set_config(\'lock_timeout\', \'30s\', true), set_config(\'statement_timeout\', \'60s\', true)',
    // one lock for every write, as LockService.getScriptLock() was; held until commit
    lock: 'select pg_advisory_xact_lock(7461102026)',
    meta: 'select name, kind, rev::text as rev, gen::text as gen, tomb_floor::text as tomb_floor from app.sheet_meta',
    settings: 'select key, value from app.settings',
    kvLive: 'select key, value, extract(epoch from expires_at)::float8 as exp from app.kv_cache where expires_at > now()',
    txCounters: 'select prefix, year, n::text as n from app.tx_counters',
    // $1 JSON [{k, v}]
    settingsUpsert: 'insert into app.settings (key, value) select x.k, x.v from jsonb_to_recordset($1::jsonb) as x(k text, v text) ' +
      'on conflict (key) do update set value = excluded.value, updated_at = now()',
    settingsDelete: 'delete from app.settings where key in (select jsonb_array_elements_text($1::jsonb))',
    // $1 JSON [{k, v, ttl}]
    kvUpsert: 'insert into app.kv_cache (key, value, expires_at) select x.k, x.v, now() + make_interval(secs => x.ttl) from jsonb_to_recordset($1::jsonb) as x(k text, v text, ttl float8) ' +
      'on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at',
    kvDelete: 'delete from app.kv_cache where key in (select jsonb_array_elements_text($1::jsonb))',
    kvPurge: 'delete from app.kv_cache where expires_at < now() - interval \'1 hour\'',
    // $1 JSON [{p, y, n}]: never lowers a counter
    txUpsert: 'insert into app.tx_counters as c (prefix, year, n) select x.p, x.y, x.n from jsonb_to_recordset($1::jsonb) as x(p text, y int, n bigint) ' +
      'on conflict (prefix, year) do update set n = greatest(c.n, excluded.n)',
    // $1 sheet name
    metaBump: 'update app.sheet_meta set rev = nextval(\'app.rev_seq\') where name = $1 returning rev::text as rev, gen::text as gen',
    metaRewrite: 'update app.sheet_meta set rev = nextval(\'app.rev_seq\'), gen = gen + 1 where name = $1 returning rev::text as rev, gen::text as gen',
    metaAddExtra: 'insert into app.sheet_meta (name, kind) values ($1, \'extra\') on conflict (name) do nothing',
    metaDropExtra: 'delete from app.sheet_meta where name = $1 and kind = \'extra\'',
    // $1 sheet, $2 JSON array of ids
    tombstone: 'insert into app.tombstones (sheet, id, rev) select $1, x, nextval(\'app.rev_seq\') from jsonb_array_elements_text($2::jsonb) as x',
    tombDelta: 'select id, rev::text as rev from app.tombstones where sheet = $1 and rev > $2::bigint',
    tombPrune: 'with old as (delete from app.tombstones where rev <= $1::bigint returning sheet) ' +
      'update app.sheet_meta m set tomb_floor = greatest(m.tomb_floor, $1::bigint) where m.name in (select sheet from old)',
    extraLoad: 'select id, raw, updated_text from app.extra_sheets where sheet = $1 order by seq',
    extraRemoveAll: 'delete from app.extra_sheets where sheet = $1',
    extraInsert: 'insert into app.extra_sheets (sheet, id, raw, updated_text) ' +
      'select $1, x.id, x.raw, x.upd from rows from (jsonb_to_recordset($2::jsonb) as (id text, raw text, upd text)) with ordinality as x(id, raw, upd, ord) order by x.ord',
    fileGet: 'select id, path, name, mime, size from app.files where id = $1',
    fileInsert: 'insert into app.files (id, path, name, mime, size, sha256, source) values ($1, $2, $3, $4, $5, $6, $7) ' +
      'on conflict (id) do update set path = excluded.path, name = excluded.name, mime = excluded.mime, size = excluded.size, sha256 = excluded.sha256',
    securityEvent: 'insert into app.security_events (kind, detail) values ($1, $2)'
  };
  var body = [
    '// GENERATED by tools/gen-supabase-sql.js from SHEETS in Code.gs. Do not edit by hand.',
    '// Every SQL statement the backend runs is a constant here; values always travel as',
    '// bound parameters ($1, $2 ...). tests/run-supabase.js greps the engine for any other SQL.',
    'export const SHEET_NAMES = Object.freeze(' + JSON.stringify(names) + ');',
    'export const COMMON = Object.freeze(' + JSON.stringify(common, null, 2) + ');',
    'const PER = ' + JSON.stringify(per, null, 2) + ';',
    'for (const k of Object.keys(PER)) Object.freeze(PER[k]);',
    'export const TABLE = Object.freeze(PER);',
    ''
  ].join('\n');
  return body;
}

function main() {
  var sheets = sheetsFromCode();
  var mig = migration(sheets), st = statements(sheets);
  if (process.argv.indexOf('--check') >= 0) {
    var ok = fs.existsSync(MIGRATION) && fs.readFileSync(MIGRATION, 'utf8') === mig &&
      fs.existsSync(STATEMENTS) && fs.readFileSync(STATEMENTS, 'utf8') === st;
    if (!ok) { console.error('supabase SQL is out of date: run node tools/gen-supabase-sql.js'); process.exit(1); }
    return;
  }
  fs.mkdirSync(path.dirname(MIGRATION), { recursive: true });
  fs.mkdirSync(path.dirname(STATEMENTS), { recursive: true });
  fs.writeFileSync(MIGRATION, mig);
  fs.writeFileSync(STATEMENTS, st);
  console.log('wrote ' + path.relative(ROOT, MIGRATION) + ' and ' + path.relative(ROOT, STATEMENTS) + ' (' + Object.keys(sheets).length + ' sheets)');
}
if (require.main === module) main();
module.exports = { sheetsFromCode: sheetsFromCode, migration: migration, statements: statements };
