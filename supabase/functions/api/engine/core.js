// The Apps Script host, rebuilt over Postgres. Runtime-agnostic (Deno on Supabase Edge, Node
// in the tests): it imports only node:crypto / node:buffer, which both provide.
//
// The design in one paragraph (README.md has the long form):
// the .gs code is synchronous and Postgres is not. So a request never asks Postgres anything
// while the .gs code runs. It runs against an in-memory copy of the sheets it needs (kept per
// isolate, refreshed by delta from a per-table revision), with every write, property, cache
// entry, mail and upload buffered in a Session. When the code reaches for something that is not
// in memory (a table not loaded, an outbound HTTP answer, a stored file, the write lock in a
// request that started read-only) the Session records the need, marks the attempt "poisoned"
// and throws; whatever the .gs code does with that exception, the attempt's result is thrown
// away, the need is met asynchronously, and the action runs again from the start. A clean
// attempt's buffers are written in one transaction, under one advisory lock for writes (the
// old global LockService lock), and only then are mails sent and caches updated.

import { createHmac, createSign, createHash, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { gzipSync, gunzipSync } from 'node:zlib';
import { COMMON, TABLE, SHEET_NAMES } from './statements.js';

export const HEADER = Object.freeze(['id', 'data', 'updatedAt']);
const MAX_ATTEMPTS = 12;

// CacheService keys every instance must share (security state); everything else is local.
// two-step sign-in's strikes, lock and last used step (2026-12-10) are security state too
const SHARED_CACHE = [/^lock_/, /^fail_/, /^tfa(fail|lock|step|used)_/, /^fpwait_/, /^fp_hour_/, /^push_reg_/, /^push_test_/, /^TR_CATCHUP_RUNNING$/, /^trf:/];
export function isSharedCacheKey(k) { return SHARED_CACHE.some((r) => r.test(k)); }
// TXSEQ_<prefix>_<year> live in app.tx_counters, not in settings
const TXSEQ = /^TXSEQ_([A-Z]{3})_(\d{4})$/;

class ReplaySignal extends Error {
  constructor(kind) { super('__replay__:' + kind); this.replay = true; }
}

// ---------- per-isolate stores ----------

// The tables' rows as last read: name -> {rev, gen, rows: [[id, raw, upd]...] in sheet order}
export class SnapshotStore {
  constructor(budgetBytes) { this.t = new Map(); this.budget = budgetBytes || 96 * 1024 * 1024; this.bytes = 0; }
  get(name) { const s = this.t.get(name); if (s) { this.t.delete(name); this.t.set(name, s); } return s || null; }
  fresh(name, meta) { const s = this.t.get(name), m = meta && meta[name]; return !!(s && m && s.rev === m.rev && s.gen === m.gen); }
  set(name, snap) {
    const old = this.t.get(name); if (old) this.bytes -= old.bytes;
    snap.bytes = snap.rows.reduce((a, r) => a + r[0].length + r[1].length + r[2].length + 48, 0);
    this.t.delete(name); this.t.set(name, snap); this.bytes += snap.bytes;
    for (const [k, v] of this.t) { if (this.bytes <= this.budget || k === name) break; this.t.delete(k); this.bytes -= v.bytes; }
  }
  drop(name) { const s = this.t.get(name); if (s) { this.bytes -= s.bytes; this.t.delete(name); } }
}

// CacheService's local tier: LRU with TTL and a byte budget
export class LocalCache {
  constructor(budgetBytes, now) { this.m = new Map(); this.budget = budgetBytes || 48 * 1024 * 1024; this.bytes = 0; this.now = now || Date.now; }
  get(k) {
    const e = this.m.get(k); if (!e) return null;
    if (e.exp <= this.now()) { this.del(k); return null; }
    this.m.delete(k); this.m.set(k, e); return e.v;
  }
  put(k, v, ttlSec) {
    v = String(v); this.del(k);
    const ttl = Math.min(Math.max(Number(ttlSec) || 600, 1), 21600);
    this.m.set(k, { v, exp: this.now() + ttl * 1000 }); this.bytes += v.length * 2 + k.length * 2;
    for (const [kk, e] of this.m) { if (this.bytes <= this.budget) break; this.m.delete(kk); this.bytes -= e.v.length * 2 + kk.length * 2; }
  }
  del(k) { const e = this.m.get(k); if (e) { this.m.delete(k); this.bytes -= e.v.length * 2 + k.length * 2; } }
  keys() { return Array.from(this.m.keys()); }
}

// ---------- small helpers ----------
const toBuf = (x) => Buffer.isBuffer(x) ? x : Array.isArray(x) ? Buffer.from(x.map((b) => b & 255)) : x instanceof Uint8Array ? Buffer.from(x) : Buffer.from(String(x), 'utf8');
const bytesOf = (b) => Array.from(b);
function pad2(n) { return (n < 10 ? '0' : '') + n; }

// Utilities.formatDate with Java SimpleDateFormat letters, in the given time zone (Intl)
const FMT = new Map();
export function formatDate(d, tz, fmt) {
  d = d instanceof Date ? d : new Date(d);
  if (isNaN(d.getTime())) throw new Error('Invalid date');
  const zone = tz === 'GMT' ? 'UTC' : (tz || 'Asia/Riyadh');
  let f = FMT.get(zone);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }); FMT.set(zone, f); }
  const p = {}; for (const x of f.formatToParts(d)) p[x.type] = x.value;
  const ms = d.getUTCMilliseconds();
  const map = { yyyy: p.year, yy: p.year.slice(2), MM: p.month, dd: p.day, HH: p.hour === '24' ? '00' : p.hour, mm: p.minute, ss: p.second, SSS: String(ms).padStart(3, '0'), EEE: p.weekday };
  return String(fmt).replace(/'([^']*)'|yyyy|yy|MM|dd|HH|mm|ss|SSS|EEE/g, (m, lit) => lit !== undefined ? lit : map[m]);
}

function blob(bytesOrStr, mime, name) {
  const buf = typeof bytesOrStr === 'string' ? Buffer.from(bytesOrStr, 'utf8') : toBuf(bytesOrStr || []);
  let blobName = name || 'blob', type = mime || 'application/octet-stream';
  return {
    _buf: buf,
    getDataAsString: () => buf.toString('utf8'),
    getBytes: () => bytesOf(buf),
    setName(n) { blobName = n; return this; }, getName: () => blobName,
    getContentType: () => type, setContentType(t) { type = t; return this; },
    copyBlob() { return blob(Buffer.from(buf), type, blobName); }
  };
}

// ---------- the Session: one attempt at one request ----------

class SheetState {
  constructor(name, rows, opts) {
    this.name = name; this.rows = rows; this.loaded = !!rows;
    this.appended = []; this.dirty = new Set();
    this.structural = !!(opts && opts.structural); this.isNew = !!(opts && opts.isNew); this.deleted = false;
    this.origName = name;
  }
}

export class Session {
  constructor(eng, ctx, opts) {
    this.eng = eng; this.ctx = ctx;           // ctx: {mode, meta, settings, kv, tx} for this transaction
    this.inline = opts.inline || null;        // tests' ambient mode: needs are met synchronously
    this.lockMode = opts.lockMode;            // 'held' (write tx or ambient) | 'none' (read tx)
    this.memo = opts.memo;                    // survives attempts: fetch answers, files
    this.sheets = new Map();                  // name -> SheetState
    this.props = new Map(); this.propDel = new Set();
    this.kvPut = new Map(); this.kvDel = new Set();
    this.localPut = new Map(); this.localDel = new Set();
    this.mails = []; this.uploads = []; this.fetchN = 0;
    this.needs = { tables: new Set(), fetch: null, file: null, lock: false };
    this.poisoned = false; this.lockDepth = 0; this.touched = new Set();
  }
  // a need the .gs code cannot proceed without: record it, poison the attempt, unwind
  need(kind, val) {
    if (kind === 'table') this.needs.tables.add(val);
    else if (!this.poisoned) { if (kind === 'lock') this.needs.lock = true; else this.needs[kind] = val; }
    this.poisoned = true;
    throw new ReplaySignal(kind);
  }
  guardWrite() {
    if (this.poisoned) throw new ReplaySignal('poisoned');
    if (this.lockMode === 'none') this.need('lock');
  }
  // ---- sheets ----
  existsInDb(name) { return !!(this.ctx.meta[name]); }
  state(name) {
    let st = this.sheets.get(name);
    if (st) return st.deleted ? null : st;
    if (!this.existsInDb(name)) return null;
    const rows = this.eng.snapshotRows(name, this.ctx.meta);
    st = new SheetState(name, rows ? [HEADER.slice()].concat(rows) : null);
    this.sheets.set(name, st);
    return st;
  }
  requireLoaded(st) {
    if (st.loaded) return st;
    if (this.poisoned) throw new ReplaySignal('poisoned');
    if (this.inline) {
      const rows = this.inline.loadTable(st.name, this.ctx);
      st.rows = [HEADER.slice()].concat(rows); st.loaded = true;
      // rows appended before the load go after it, as written (only the ambient mode can get here)
      for (const r of st.appended) { st.rows.push(r); if (r[0]) st.dirty.add(String(r[0])); }
      st.appended = [];
      return st;
    }
    this.need('table', st.name);
  }
  // ---- properties ----
  getProp(k) {
    const env = this.eng.envProps[k];
    if (env !== undefined) return env;
    if (this.propDel.has(k)) return null;
    if (this.props.has(k)) return this.props.get(k);
    const m = TXSEQ.exec(k);
    if (m) { const n = this.ctx.tx[m[1] + '_' + m[2]]; return n == null ? null : String(n); }
    const v = this.ctx.settings[k];
    return v === undefined ? null : v;
  }
  allProps() {
    const out = {};
    for (const k of Object.keys(this.ctx.settings)) out[k] = this.ctx.settings[k];
    for (const k of Object.keys(this.ctx.tx)) { const [p, y] = k.split('_'); out['TXSEQ_' + p + '_' + y] = String(this.ctx.tx[k]); }
    for (const [k, v] of this.props) out[k] = v;
    for (const k of this.propDel) delete out[k];
    for (const k of Object.keys(this.eng.envProps)) out[k] = this.eng.envProps[k];
    return out;
  }
  setProp(k, v) {
    k = String(k); v = String(v);
    if (this.eng.envProps[k] !== undefined) throw new Error('read_only_property');
    if (this.eng.secretKeys.has(k)) throw new Error('secret_property_not_configured');
    this.guardWrite();
    this.propDel.delete(k); this.props.set(k, v);
  }
  delProp(k) { this.guardWrite(); this.props.delete(k); this.propDel.add(String(k)); }
  // ---- cache ----
  cacheGet(k) {
    k = String(k);
    if (isSharedCacheKey(k)) {
      if (this.kvDel.has(k)) return null;
      if (this.kvPut.has(k)) return this.kvPut.get(k).v;
      const e = this.ctx.kv[k];
      return e && e.exp * 1000 > this.eng.now() ? e.v : null;
    }
    if (this.localDel.has(k)) return null;
    if (this.localPut.has(k)) return this.localPut.get(k).v;
    return this.eng.local.get(k);
  }
  cachePut(k, v, ttl) {
    k = String(k); v = String(v);
    if (Buffer.byteLength(v, 'utf8') > 100 * 1024) throw new Error('Argument too large: value');
    if (isSharedCacheKey(k)) { this.guardWrite(); this.kvDel.delete(k); this.kvPut.set(k, { v, ttl: Number(ttl) || 600 }); return; }
    if (this.poisoned) return;
    this.localDel.delete(k); this.localPut.set(k, { v, ttl: Number(ttl) || 600 });
  }
  cacheDel(k) {
    k = String(k);
    if (isSharedCacheKey(k)) { this.guardWrite(); this.kvPut.delete(k); this.kvDel.add(k); return; }
    if (this.poisoned) return;
    this.localPut.delete(k); this.localDel.add(k);
  }
}

// ---------- the engine: services the .gs code sees, and the request driver ----------

export function createEngine(cfg) {
  cfg = cfg || {};
  const eng = {
    cfg,
    now: cfg.now || Date.now,
    store: new SnapshotStore(cfg.snapshotBudget),
    local: null,
    learned: new Map(),       // action -> {tables:Set, write:bool}
    envProps: cfg.envProps || {},             // e.g. {SECRET: <from APP_SECRET>}
    secretKeys: new Set(cfg.secretKeys || []), // never stored in app.settings
    cur: null,                                 // the Session the .gs code is running in
    svc: { getProperty: 0, getProperties: 0, cacheGet: 0, sheetRead: 0 },
    sent: cfg.sentLog || [],                   // mails handed to the sender
    handles: new Map(),                        // stable Sheet objects (by original name)
    lockView: { get held() { return !!(eng.cur && eng.cur.lockDepth > 0); } }
  };
  eng.local = new LocalCache(cfg.cacheBudget, eng.now);

  eng.snapshotRows = function (name, meta) {
    if (!eng.store.fresh(name, meta)) return null;
    return eng.store.get(name).rows.slice();
  };
  function S() {
    if (!eng.cur && eng.ambient) eng.cur = eng.ambient();   // tests: direct calls outside a request
    if (!eng.cur) throw new Error('no active request');
    return eng.cur;
  }

  // ---- SpreadsheetApp ----
  function handle(name) {
    let h = eng.handles.get(name);
    if (h) return h;
    h = makeSheetHandle(name); eng.handles.set(name, h); return h;
  }
  function makeSheetHandle(initialName) {
    const h = {
      _name: initialName,
      st() { const s = S(); const st = s.state(h._name); if (!st) throw new Error('Sheet ' + h._name + ' was deleted'); s.touched.add(h._name); return st; },
      getName() { return h._name; },
      setName(n) {
        const s = S(); s.guardWrite(); n = String(n);
        if (n === h._name) return h;
        if (s.state(n)) throw new Error('A sheet with the name "' + n + '" already exists. Please enter another name.');
        const st = s.requireLoaded(h.st());
        const from = h._name;
        s.sheets.set(from, Object.assign(new SheetState(from, null), { deleted: true, structural: true }));
        st.name = n; st.structural = true; s.sheets.set(n, st);
        eng.handles.delete(from); h._name = n; eng.handles.set(n, h);
        return h;
      },
      getLastRow() { return S().requireLoaded(h.st()).rows.length; },
      setFrozenRows() { return h; },
      getRange(r1, c1, nr, nc) {
        nr = nr == null ? 1 : nr; nc = nc == null ? 1 : nc;
        return {
          getValues() {
            const s = S(); const st = s.requireLoaded(h.st()); eng.svc.sheetRead++;
            const out = [];
            for (let i = 0; i < nr; i++) {
              const row = st.rows[r1 - 1 + i] || ['', '', ''];
              const o = []; for (let j = 0; j < nc; j++) o.push(row[c1 - 1 + j] === undefined ? '' : row[c1 - 1 + j]);
              out.push(o);
            }
            return out;
          },
          getValue() { return this.getValues()[0][0]; },
          setValues(vals) {
            const s = S(); s.guardWrite(); const st = s.requireLoaded(h.st());
            for (let i = 0; i < vals.length; i++) {
              const ri = r1 - 1 + i;
              const old = st.rows[ri] || ['', '', ''];
              const nu = old.slice();
              for (let j = 0; j < vals[i].length; j++) nu[c1 - 1 + j] = cell(vals[i][j]);
              if (ri === 0 && !st.isNew) throw new Error('header_row_is_fixed');
              while (st.rows.length < ri) st.rows.push(['', '', '']);
              st.rows[ri] = nu;
              if (old[0]) st.dirty.add(String(old[0]));
              if (nu[0]) st.dirty.add(String(nu[0]));
            }
            return this;
          }
        };
      },
      appendRow(arr) {
        const s = S(); s.guardWrite(); const st = h.st();
        const row = arr.map(cell);
        while (row.length < 3) row.push('');
        if (st.loaded) {
          if (st.rows.length === 0) { st.rows.push(row); return h; } // a new tab's header
          st.rows.push(row); if (row[0]) st.dirty.add(String(row[0]));
        } else st.appended.push(row);
        return h;
      },
      deleteRow(r) {
        const s = S(); s.guardWrite(); const st = s.requireLoaded(h.st());
        if (r < 2) throw new Error('header_row_is_fixed');
        const old = st.rows.splice(r - 1, 1)[0];
        if (old && old[0]) st.dirty.add(String(old[0]));
        return h;
      },
      // the raw rows, header first (tests: the sweep of every cell)
      get _rows() { const s = S(); return s.requireLoaded(h.st()).rows; }
    };
    return h;
  }
  function cell(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return v.toISOString();
    return typeof v === 'string' ? v : String(v);
  }
  const spreadsheet = {
    getSheetByName(n) { const s = S(); const st = s.state(String(n)); return st ? handle(st.name) : null; },
    insertSheet(n) {
      const s = S(); s.guardWrite(); n = String(n);
      if (s.state(n)) throw new Error('A sheet with the name "' + n + '" already exists. Please enter another name.');
      if (!/^[A-Za-z0-9_ .:-]{1,100}$/.test(n)) throw new Error('invalid_sheet_name');
      s.sheets.set(n, new SheetState(n, [], { structural: true, isNew: true }));
      eng.handles.delete(n);
      return handle(n);
    },
    getSheets() {
      const s = S(); const names = new Set(Object.keys(s.ctx.meta));
      for (const [n, st] of s.sheets) { if (st.deleted) names.delete(n); else names.add(n); }
      return Array.from(names).map(handle);
    },
    deleteSheet(h) {
      const s = S(); s.guardWrite(); const n = h.getName();
      // a core table cannot be dropped, so deleting its tab empties it: every row goes, the table
      // stays (sheet_() would recreate the tab empty on the next use, which is the same thing)
      if (SHEET_NAMES.indexOf(n) >= 0) {
        const st = s.requireLoaded(h.st());
        for (const r of st.rows.slice(1)) if (r && r[0]) st.dirty.add(String(r[0]));
        st.rows = st.rows.slice(0, 1); st.appended = [];
        return;
      }
      s.sheets.set(n, Object.assign(new SheetState(n, null), { deleted: true, structural: true }));
    },
    getId() { return 'supabase'; }
  };
  const SpreadsheetApp = {
    flush() {},
    getActiveSpreadsheet() { return spreadsheet; },
    openById() { return spreadsheet; }
  };

  // ---- PropertiesService ----
  const scriptProps = {
    getProperty(k) { eng.svc.getProperty++; return S().getProp(String(k)); },
    getProperties() { eng.svc.getProperties++; return S().allProps(); },
    setProperty(k, v) { S().setProp(k, v); return scriptProps; },
    setProperties(o) { for (const k of Object.keys(o || {})) S().setProp(k, o[k]); return scriptProps; },
    deleteProperty(k) { S().delProp(k); return scriptProps; },
    getKeys() { return Object.keys(S().allProps()); }
  };
  const PropertiesService = { getScriptProperties: () => scriptProps };

  // ---- CacheService ----
  const scriptCache = {
    get(k) { eng.svc.cacheGet++; return S().cacheGet(k); },
    getAll(keys) { const out = {}; for (const k of keys) { const v = S().cacheGet(k); if (v !== null) out[k] = v; } return out; },
    put(k, v, ttl) { S().cachePut(k, v, ttl); },
    putAll(o, ttl) { for (const k of Object.keys(o)) S().cachePut(k, o[k], ttl); },
    remove(k) { S().cacheDel(k); },
    removeAll(keys) { for (const k of keys) S().cacheDel(k); }
  };
  const CacheService = { getScriptCache: () => scriptCache };

  // ---- LockService: the transaction's advisory lock, counted per Session ----
  const LockService = {
    getScriptLock() {
      let mine = false;
      return {
        waitLock() { const s = S(); if (mine) return; if (s.lockMode === 'none') s.need('lock'); mine = true; s.lockDepth++; },
        tryLock() { const s = S(); if (mine) return true; if (s.lockMode === 'none') s.need('lock'); mine = true; s.lockDepth++; return true; },
        hasLock() { return mine; },
        releaseLock() { if (mine) { mine = false; S().lockDepth = Math.max(0, S().lockDepth - 1); } }
      };
    },
    getUserLock() { return LockService.getScriptLock(); },
    getDocumentLock() { return LockService.getScriptLock(); }
  };

  // ---- Utilities ----
  const Utilities = {
    getUuid: () => randomUUID(),
    computeHmacSha256Signature: (value, key) => bytesOf(createHmac('sha256', toBuf(key)).update(toBuf(value)).digest()),
    computeRsaSha256Signature: (value, key) => bytesOf(createSign('RSA-SHA256').update(toBuf(value)).sign(String(key))),
    computeDigest: (alg, value) => bytesOf(createHash(String(alg && alg.name || alg).toLowerCase().replace('_', '')).update(toBuf(value)).digest()),
    DigestAlgorithm: { SHA_256: 'sha256', SHA_1: 'sha1', MD5: 'md5' },
    // Apps Script's web-safe base64 keeps the '=' padding. It matters: tokens and the
    // 120-round password hashes are built from these strings, so the port must spell them
    // exactly as Apps Script does or no existing password or session would verify.
    base64EncodeWebSafe: (x) => toBuf(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    base64DecodeWebSafe: (s) => bytesOf(Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
    base64Encode: (x) => toBuf(x).toString('base64'),
    base64Decode: (s) => bytesOf(Buffer.from(String(s), 'base64')),
    formatDate,
    newBlob: blob,
    // the chatbot's full report link is gzipped (WhatsApp.gs waCardUrl_); Apps Script has both
    gzip: (b, name) => blob(gzipSync(b && b._buf ? b._buf : toBuf(b.getBytes ? b.getBytes() : b)), 'application/x-gzip', name),
    ungzip: (b) => blob(gunzipSync(b && b._buf ? b._buf : toBuf(b.getBytes ? b.getBytes() : b))),
    sleep: () => {},
    Charset: { UTF_8: 'UTF-8' }
  };

  // ---- MailApp / GmailApp: buffered, handed to the sender after commit ----
  function queueMail(to, subject, body, opts) {
    const s = S();
    const m = typeof to === 'object' && to !== null ? to : { to, subject, body, htmlBody: opts && opts.htmlBody, name: opts && opts.name, replyTo: opts && opts.replyTo };
    if (s.poisoned) throw new ReplaySignal('poisoned');
    const msg = { to: String(m.to || ''), subject: String(m.subject || ''), body: String(m.body || ''), html: m.htmlBody || null, name: m.name || null, replyTo: m.replyTo || null };
    if (s.inline) { s.inline.mail(msg); return; }
    s.mails.push(msg);
  }
  const MailApp = { sendEmail: queueMail, getRemainingDailyQuota: () => cfg.mailQuota == null ? 100 : cfg.mailQuota };
  const GmailApp = { sendEmail: (to, subject, body, o) => queueMail(to, subject, body, o) };

  // ---- UrlFetchApp: answers memoised per request; a miss is a need ----
  function respObj(r, url, mute) {
    if (!mute && r.code >= 400) throw new Error('Request failed for ' + url + ' returned code ' + r.code + '. Truncated server response: ' + String(r.body || '').slice(0, 200));
    return {
      getResponseCode: () => r.code,
      getContentText: () => String(r.body == null ? '' : r.body),
      getHeaders: () => r.headers || {},
      getAllHeaders: () => r.headers || {},
      getBlob: () => blob(String(r.body == null ? '' : r.body), (r.headers && r.headers['content-type']) || 'text/plain')
    };
  }
  function normReq(url, o) {
    o = o || {};
    const method = String(o.method || 'get').toUpperCase();
    const headers = Object.assign({}, o.headers || {});
    let body;
    if (o.payload !== undefined && o.payload !== null) {
      if (typeof o.payload === 'object' && !(o.payload instanceof Uint8Array) && !Array.isArray(o.payload)) {
        body = new URLSearchParams(o.payload).toString();
        if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      } else body = String(o.payload);
      if (o.contentType && !headers['Content-Type']) headers['Content-Type'] = o.contentType;
    }
    return { url: String(url), method, headers, body, mute: !!o.muteHttpExceptions, options: o };
  }
  function fetchMany(reqs, tag) {
    const s = S();
    if (s.poisoned) throw new ReplaySignal('poisoned');
    const n = s.fetchN++;
    const key = tag + '#' + n + ' ' + reqs.map((r) => r.method + ' ' + r.url).join(' | ');
    // a network failure (DNS, refused, timeout) is thrown inside the .gs code, as UrlFetchApp does,
    // so the code's own try/catch decides; it must never fail the whole request from outside
    const give = (out) => { if (out && out.__fetchError) throw new Error(out.__fetchError); return out; };
    if (s.memo.fetch.has(key)) return give(s.memo.fetch.get(key));
    if (s.inline) {
      let out; try { out = s.inline.fetch(reqs, tag); } catch (e) { out = { __fetchError: String(e && e.message || e) }; }
      s.memo.fetch.set(key, out); return give(out);
    }
    s.need('fetch', { key, reqs, tag });
  }
  const UrlFetchApp = {
    fetch(url, o) { const q = normReq(url, o); const r = fetchMany([q], 'one')[0]; return respObj(r, q.url, q.mute); },
    fetchAll(list) {
      const qs = list.map((x) => normReq(x.url, x));
      const rs = fetchMany(qs, 'all');
      return rs.map((r, i) => respObj(r, qs[i].url, qs[i].mute));
    }
  };

  // ---- DriveApp -> Storage (bucket deposit-slips) ----
  function fileObj(f) {
    return {
      getId: () => f.id, getName: () => f.name || 'file', getMimeType: () => f.mime || 'application/octet-stream',
      getSize: () => f.bytes.length,
      getBlob: () => blob(f.bytes, f.mime, f.name),
      setSharing() { return this; }, setTrashed() { return this; }
    };
  }
  function folderObj(id) {
    return {
      getId: () => id,
      createFile(b) {
        const s = S(); s.guardWrite();
        const buf = b && b._buf ? b._buf : toBuf(b.getBytes());
        const mime = (b.getContentType && b.getContentType()) || 'application/octet-stream';
        if (buf.length < 1 || buf.length > 10 * 1024 * 1024) throw new Error('file_too_large');
        // stored already, before the lock was taken again (runRequest): the same file keeps its id
        const sha = createHash('sha256').update(buf).digest('hex'), done = (s.memo.stored || []).find((x) => x.sha === sha && x.mime === mime && !s.uploads.some((u) => u.id === x.id));
        const fid = done ? done.id : 'sb-' + randomUUID();
        const f = { id: fid, name: b.getName ? b.getName() : 'file', mime, bytes: buf, sha, stored: !!done, path: done ? done.path : 'slips/' + new Date(eng.now()).toISOString().slice(0, 7) + '/' + fid };
        s.uploads.push(f);
        s.memo.files.set(fid, f);
        return fileObj(f);
      }
    };
  }
  const DriveApp = {
    Access: { PRIVATE: 'PRIVATE', ANYONE: 'ANYONE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
    Permission: { NONE: 'NONE', VIEW: 'VIEW', EDIT: 'EDIT' },
    createFolder() { return folderObj('storage:deposit-slips'); },
    getFolderById(id) { return folderObj(String(id)); },
    getFileById(id) {
      const s = S(); id = String(id);
      if (s.memo.files.has(id)) { const f = s.memo.files.get(id); if (!f) throw new Error('No item with the given ID could be found.'); return fileObj(f); }
      if (s.poisoned) throw new ReplaySignal('poisoned');
      if (s.inline) { const f = s.inline.file(id); s.memo.files.set(id, f); if (!f) throw new Error('No item with the given ID could be found.'); return fileObj(f); }
      s.need('file', id);
    }
  };

  // ---- the rest ----
  const ContentService = {
    MimeType: { JSON: 'JSON', TEXT: 'TEXT' },
    createTextOutput(text) { return { _text: String(text), setMimeType() { return this; }, getContent() { return this._text; } }; }
  };
  const triggers = cfg.triggers || { list: [] };
  const ScriptApp = {
    getProjectTriggers: () => triggers.list.map((h) => ({ getHandlerFunction: () => h, getUniqueId: () => 'cron:' + h })),
    newTrigger(fn) {
      const b = { timeBased: () => b, everyDays: () => b, everyHours: () => b, atHour: () => b, nearMinute: () => b, inTimezone: () => b,
        create() { if (triggers.onCreate) triggers.onCreate(fn); else if (triggers.list.indexOf(fn) < 0) triggers.list.push(fn); return { getHandlerFunction: () => fn }; } };
      return b;
    },
    deleteTrigger() {}
  };
  const LanguageApp = {
    translate(text, from, to) {
      if (cfg.translate) return cfg.translate(text, from, to);
      // The Apps Script bridge (bridge/Bridge.gs) still has Google Translate for free: asked like
      // any outbound call, so the answer is memoised and the attempt replays once it is in
      if (cfg.bridge && cfg.bridge.url) {
        const r = fetchMany([{ url: cfg.bridge.url, method: 'POST', headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ op: 'translate', secret: cfg.bridge.secret, text: String(text), from: String(from || ''), to: String(to) }), mute: true }], 'tr')[0];
        let j = null; try { j = JSON.parse(r.body); } catch (e) { /* below */ }
        if (r.code !== 200 || !j || !j.ok) throw new Error('Service invoked too many times: translate');
        return String(j.text);
      }
      // No machine translation on this backend: the .gs code treats this exactly like a
      // Google Translate refusal (sets the name aside, keeps the stored translations). Returning
      // the source text would store Arabic as the "English" and stop it ever being translated.
      throw new Error('Service invoked too many times: translate');
    }
  };
  const Session_ = { getScriptTimeZone: () => 'Asia/Riyadh', getActiveUser: () => ({ getEmail: () => '' }), getEffectiveUser: () => ({ getEmail: () => '' }) };
  const Logger = { log: () => {} };

  eng.G = {
    SpreadsheetApp, PropertiesService, CacheService, LockService, Utilities, MailApp, GmailApp, UrlFetchApp,
    DriveApp, LanguageApp, ContentService, ScriptApp, Logger, Session: Session_, console: cfg.console || console
  };
  return eng;
}

// ---------- the request driver (a generator: the same code runs async in the Edge Function
// and synchronously in the Node tests) ----------
//
// Yields operations; the runner answers them:
//   {op:'qs', list:[{sql, params}]}  -> array of row arrays (one per statement, in order)
//   {op:'fetch', reqs}                -> [{code, body, headers}]
//   {op:'fileGet', id, path}          -> Uint8Array | null
//   {op:'filePut', path, bytes, mime} -> true
//   {op:'mail', msg}                  -> anything (after commit, failures only logged)

const q = (sql, params) => ({ sql, params: params || [] });
function* qs(list) { return yield { op: 'qs', list }; }

function parseMeta(rows) {
  const meta = {};
  for (const r of rows) meta[r.name] = { kind: r.kind, rev: String(r.rev), gen: String(r.gen), tomb_floor: String(r.tomb_floor) };
  return meta;
}

// bring the isolate's snapshots of `names` up to date with meta, inside the current tx
export function* refreshTables(eng, names, meta) {
  const plan = [], list = [];
  for (const name of names) {
    const m = meta[name]; if (!m || eng.store.fresh(name, meta)) continue;
    const snap = eng.store.get(name);
    if (m.kind === 'extra') { plan.push({ name, kind: 'extra' }); list.push(q(COMMON.extraLoad, [name])); continue; }
    if (!TABLE[name]) continue;
    const canDelta = snap && snap.gen === m.gen && BigInt(snap.rev) >= BigInt(m.tomb_floor);
    if (canDelta) {
      plan.push({ name, kind: 'delta', snap });
      list.push(q(TABLE[name].loadDelta, [snap.rev]), q(COMMON.tombDelta, [name, snap.rev]));
    } else { plan.push({ name, kind: 'full' }); list.push(q(TABLE[name].loadAll)); }
  }
  if (!list.length) return;
  const res = yield* qs(list);
  let i = 0;
  for (const p of plan) {
    const m = meta[p.name];
    if (p.kind === 'full' || p.kind === 'extra') {
      const rows = res[i++].map((r) => [r.id, r.raw, r.updated_text]);
      eng.store.set(p.name, { rev: m.rev, gen: m.gen, rows });
    } else {
      const delta = res[i++], tomb = res[i++];
      const rows = p.snap.rows.slice(), idx = new Map(rows.map((r, k) => [r[0], k]));
      for (const r of delta) {
        const row = [r.id, r.raw, r.updated_text];
        if (idx.has(r.id)) rows[idx.get(r.id)] = row; else { idx.set(r.id, rows.length); rows.push(row); }
      }
      if (tomb.length) {
        const gone = new Set(tomb.filter((t) => !delta.some((d) => d.id === t.id && BigInt(d.rev) > BigInt(t.rev))).map((t) => t.id));
        if (gone.size) { const kept = rows.filter((r) => !gone.has(r[0])); rows.length = 0; rows.push(...kept); }
      }
      eng.store.set(p.name, { rev: m.rev, gen: m.gen, rows });
    }
  }
}

function* loadContext(eng, mode) {
  const list = [q(COMMON.role), q(COMMON.timeouts)];
  if (mode === 'write') list.push(q(COMMON.lock));
  list.push(q(COMMON.meta), q(COMMON.settings), q(COMMON.kvLive), q(COMMON.txCounters));
  let res;
  // the wait for the lock can time out here: undo it, or the connection goes back to the pool stuck in a
  // failed transaction and every later request that gets it fails too (live, 2027-01-02)
  try { res = yield* qs([q(mode === 'write' ? COMMON.begin : COMMON.beginRead)].concat(list)); }
  catch (e) { try { yield* qs([q(COMMON.rollback)]); } catch (e2) { /* the connection may be gone */ } throw e; }
  const off = mode === 'write' ? 4 : 3;
  const settings = {}; for (const r of res[off + 1]) settings[r.key] = r.value;
  const kv = {}; for (const r of res[off + 2]) kv[r.key] = { v: r.value, exp: Number(r.exp) };
  const tx = {}; for (const r of res[off + 3]) tx[r.prefix + '_' + r.year] = Number(r.n);
  return { mode, meta: parseMeta(res[off]), settings, kv, tx };
}

// The buffered effects of a clean attempt, as statements for one transaction
export function flushPlan(sess) {
  const list = [], after = [];   // after: what to do with each statement's result (snapshot updates)
  const meta = sess.ctx.meta;
  for (const [name, st] of sess.sheets) {
    const core = !!TABLE[name];
    if (st.deleted) {
      if (!st.structural) continue;
      if (core) { list.push(q(TABLE[name].removeAll), q(COMMON.metaRewrite, [name])); after.push(null, { name, rows: [] }); }
      else if (meta[name]) { list.push(q(COMMON.metaDropExtra, [name])); after.push({ drop: name }); }
      continue;
    }
    if (st.structural) {
      const rows = dedupe(st.rows.slice(1));
      if (core) {
        list.push(q(TABLE[name].removeAll), q(TABLE[name].upsert, [JSON.stringify(rows.map(rowJson))]), q(COMMON.metaRewrite, [name]));
        after.push(null, null, { name, rows });
      } else {
        list.push(q(COMMON.metaAddExtra, [name]), q(COMMON.extraRemoveAll, [name]), q(COMMON.extraInsert, [name, JSON.stringify(rows.map(rowJson))]), q(COMMON.metaRewrite, [name]));
        after.push(null, null, null, { name, rows });
      }
      continue;
    }
    if (!st.loaded) {
      if (!st.appended.length) continue;
      if (!core) throw new Error('append to an unloaded extra sheet');
      const rows = dedupe(st.appended.filter((r) => r[0]));
      list.push(q(TABLE[name].upsert, [JSON.stringify(rows.map(rowJson))]), q(COMMON.metaBump, [name]));
      after.push(null, { name, invalidate: true });
      continue;
    }
    if (!st.dirty.size) continue;
    if (!core) {   // an extra tab edited in place: rewrite it
      const rows = dedupe(st.rows.slice(1));
      list.push(q(COMMON.extraRemoveAll, [name]), q(COMMON.extraInsert, [name, JSON.stringify(rows.map(rowJson))]), q(COMMON.metaRewrite, [name]));
      after.push(null, null, { name, rows });
      continue;
    }
    const finalRows = dedupe(st.rows.slice(1));
    const present = new Map(finalRows.map((r) => [r[0], r]));
    // the .gs code rewrote the tab in another order (a sort, a clear and setValues): Postgres keeps
    // rows in seq order, so the table is written again whole, or a restart would show the old order
    const snap = sess.eng.store.get(name);
    if (snap && st.loaded && orderChanged(snap.rows, finalRows)) {
      list.push(q(TABLE[name].removeAll), q(TABLE[name].upsert, [JSON.stringify(finalRows.map(rowJson))]), q(COMMON.metaRewrite, [name]));
      after.push(null, null, { name, rows: finalRows });
      continue;
    }
    const ups = finalRows.filter((r) => st.dirty.has(r[0]));
    const gone = Array.from(st.dirty).filter((id) => !present.has(id));
    if (ups.length) { list.push(q(TABLE[name].upsert, [JSON.stringify(ups.map(rowJson))])); after.push(null); }
    if (gone.length) { list.push(q(TABLE[name].remove, [JSON.stringify(gone)]), q(COMMON.tombstone, [name, JSON.stringify(gone)])); after.push(null, null); }
    list.push(q(COMMON.metaBump, [name])); after.push({ name, rows: finalRows });
  }
  // properties
  const setP = [], txUp = [];
  for (const [k, v] of sess.props) {
    const m = TXSEQ.exec(k);
    if (m) txUp.push({ p: m[1], y: Number(m[2]), n: Number(v) || 0 }); else setP.push({ k, v });
  }
  if (setP.length) { list.push(q(COMMON.settingsUpsert, [JSON.stringify(setP)])); after.push(null); }
  if (sess.propDel.size) { list.push(q(COMMON.settingsDelete, [JSON.stringify(Array.from(sess.propDel))])); after.push(null); }
  if (txUp.length) { list.push(q(COMMON.txUpsert, [JSON.stringify(txUp)])); after.push(null); }
  // shared cache
  if (sess.kvPut.size) { list.push(q(COMMON.kvUpsert, [JSON.stringify(Array.from(sess.kvPut, ([k, e]) => ({ k, v: e.v, ttl: e.ttl })))])); after.push(null); }
  if (sess.kvDel.size) { list.push(q(COMMON.kvDelete, [JSON.stringify(Array.from(sess.kvDel))])); after.push(null); }
  // files
  for (const f of sess.uploads) {
    list.push(q(COMMON.fileInsert, [f.id, f.path, String(f.name || '').slice(0, 200), f.mime, f.bytes.length, f.sha || createHash('sha256').update(f.bytes).digest('hex'), 'upload']));
    after.push(null);
  }
  return { list, after };
}
// do the rows both lists hold appear in the same order in each?
function orderChanged(before, after) {
  const pos = new Map(); after.forEach((r, k) => pos.set(String(r[0]), k));
  let last = -1;
  for (const r of before) { const k = pos.get(String(r[0])); if (k === undefined) continue; if (k < last) return true; last = k; }
  return false;
}
function rowJson(r) { return { id: String(r[0]), raw: String(r[1]), upd: String(r[2] == null ? '' : r[2]) }; }
// one row per id, the last one written wins (a primary key cannot hold a duplicate the
// way a sheet can); blank rows are not stored
function dedupe(rows) {
  const at = new Map(), out = [];
  for (const r of rows) {
    if (!r || !r[0]) continue;
    const id = String(r[0]);
    if (at.has(id)) out[at.get(id)] = null;
    at.set(id, out.length); out.push([id, r[1] === '' || r[1] == null ? '{}' : String(r[1]), r[2] == null ? '' : String(r[2])]);
  }
  return out.filter(Boolean);
}

function applyAfterCommit(eng, sess, plan, results) {
  for (let i = 0; i < plan.after.length; i++) {
    const a = plan.after[i]; if (!a) continue;
    if (a.drop) { eng.store.drop(a.drop); continue; }
    const r = results[i] && results[i][0];
    if (a.invalidate || !r) { eng.store.drop(a.name); continue; }
    eng.store.set(a.name, { rev: String(r.rev), gen: String(r.gen), rows: a.rows });
  }
  for (const [k, e] of sess.localPut) eng.local.put(k, e.v, e.ttl);
  for (const k of sess.localDel) eng.local.del(k);
}

function satisfiable(sess) { return sess.needs.tables.size || sess.needs.fetch || sess.needs.file; }

// One request. opts: {action, mode: 'read'|'write', invoke(session) -> result, maxAttempts?}
// Returns {result, threw, error, attempts, mode, tables}
export function* runRequest(eng, opts) {
  let mode = opts.mode || 'write';
  const learned = opts.action ? eng.learned.get(opts.action) : null;
  if (learned && learned.write) mode = 'write';
  let attempts = 0, kept = null, rounds = 0, upgraded = false;
  for (let restart = 0; restart < 2; restart++) {
    const memo = kept || { fetch: new Map(), files: new Map(), stored: [] }; kept = null;
    const ctx = yield* loadContext(eng, mode);
    try {
      const want = new Set(opts.tables || []);
      if (learned) for (const t of learned.tables) want.add(t);
      yield* refreshTables(eng, want, ctx.meta);
      for (;;) {
        if (++attempts > (opts.maxAttempts || MAX_ATTEMPTS)) throw new Error('replay_limit');
        const sess = new Session(eng, ctx, { lockMode: mode === 'write' ? 'held' : 'none', memo });
        eng.cur = sess;
        let result, threw = false, error = null;
        try { result = opts.invoke(sess); }
        catch (e) { threw = true; error = e; }
        finally { eng.cur = null; }
        if (sess.poisoned) {
          if (eng.cfg.debug) eng.cfg.debug('attempt ' + attempts + ' needs', { tables: Array.from(sess.needs.tables), fetch: !!sess.needs.fetch, file: sess.needs.file, lock: sess.needs.lock, error: error && String(error.stack || error).slice(0, 400) });
          if (sess.needs.lock && mode === 'read') { yield* qs([q(COMMON.rollback)]); mode = 'write'; upgraded = true; noteLearn(eng, opts.action, sess, countUpgrade(eng, opts.action)); break; }
          if (!satisfiable(sess)) throw (error && !error.replay ? error : new Error('replay_without_need'));
          yield* meet(eng, sess, ctx);
          continue;
        }
        // A photo goes to Drive over the internet and can take seconds, a minute at worst: never with the company's
        // save lock held (2027-01-02). The lock is given back, the file is stored, and the request runs again from
        // the start, finding its file stored and its outside calls answered.
        const waiting = sess.uploads.filter((f) => !f.stored);
        if (waiting.length && mode === 'write' && rounds < 2) {
          yield* qs([q(COMMON.rollback)]);
          for (const f of waiting) { yield { op: 'filePut', path: f.path, bytes: f.bytes, mime: f.mime }; memo.stored.push({ id: f.id, path: f.path, sha: f.sha, mime: f.mime }); }
          kept = memo; rounds++; restart--; break;
        }
        const plan = flushPlan(sess);
        for (const f of waiting) yield { op: 'filePut', path: f.path, bytes: f.bytes, mime: f.mime };
        const res = plan.list.length || mode === 'read' ? yield* qs(plan.list.concat([q(COMMON.commit)])) : yield* qs([q(COMMON.commit)]);
        applyAfterCommit(eng, sess, plan, res);
        noteLearn(eng, opts.action, sess, !upgraded && mode === 'write' && (plan.list.length > 0 || !!(learned && learned.write)));
        for (const m of sess.mails) { try { yield { op: 'mail', msg: m }; } catch (e) { /* a failed send never fails the request */ } eng.sent.push(m); }
        return { result, threw, error, attempts, mode, tables: Array.from(sess.touched) };
      }
    } catch (e) {
      try { yield* qs([q(COMMON.rollback)]); } catch (e2) { /* the connection may be gone */ }
      throw e;
    }
  }
  throw new Error('replay_limit');
}

// A read that had to write once (a one-time job after an update, a counter) is not a writer for good: only the third
// time does the action start with the lock, or one such moment would put a screen back in the queue until a restart
function countUpgrade(eng, action) {
  if (!action) return false;
  const l = eng.learned.get(action) || { tables: new Set(), write: false };
  l.ups = (l.ups || 0) + 1; eng.learned.set(action, l);
  return l.ups >= 3;
}

function noteLearn(eng, action, sess, wrote) {
  if (!action) return;
  const l = eng.learned.get(action) || { tables: new Set(), write: false };
  for (const t of sess.touched) l.tables.add(t);
  for (const t of sess.needs.tables) l.tables.add(t);
  if (wrote) l.write = true;
  eng.learned.set(action, l);
}

function* meet(eng, sess, ctx) {
  // A miss loads every table at once (cfg.loadAllOnMiss, on unless set to false): the always-on
  // server holds the whole company in memory anyway (about 15 MB), and an action such as login,
  // which runs the one-time data jobs, touches twenty tables that would otherwise cost one replay each.
  if (sess.needs.tables.size) yield* refreshTables(eng, eng.cfg.loadAllOnMiss === false ? sess.needs.tables : new Set([...sess.needs.tables, ...Object.keys(ctx.meta)]), ctx.meta);
  if (sess.needs.fetch) {
    const n = sess.needs.fetch;
    let out;
    try { out = yield { op: 'fetch', reqs: n.reqs, tag: n.tag }; }
    catch (e) { out = { __fetchError: String(e && e.message || e) }; }
    sess.memo.fetch.set(n.key, out);
  }
  if (sess.needs.file) {
    const id = sess.needs.file;
    const res = yield* qs([q(COMMON.fileGet, [id])]);
    let meta = res[0][0];
    // a slip saved before the move is still a Google Drive file, named by its Drive id: the
    // runner fetches it from there (cfg.driveFallback; new uploads carry the 'sb-' prefix)
    if (!meta && eng.cfg.driveFallback && !/^sb-/.test(id) && /^[A-Za-z0-9_-]{10,}$/.test(id)) meta = { path: 'drive:' + id, name: null, mime: null };
    let f = null;
    if (meta) {
      const got = yield { op: 'fileGet', id, path: meta.path };
      // the runner answers the bytes, or {bytes, name, mime} when it knows them (a Drive file)
      const bytes = got && got.bytes ? got.bytes : got;
      if (bytes) f = { id, name: meta.name || (got && got.name) || 'file', mime: meta.mime || (got && got.mime) || 'application/octet-stream', bytes: Buffer.from(bytes), path: meta.path };
    }
    sess.memo.files.set(id, f);
  }
}

// ---------- runners ----------
export function runSync(gen, io) {
  let step = gen.next();
  while (!step.done) {
    let val, err = null;
    try { val = io.sync(step.value); } catch (e) { err = e; }
    step = err ? gen.throw(err) : gen.next(val);
  }
  return step.value;
}
export async function runAsync(gen, io) {
  let step = gen.next();
  while (!step.done) {
    let val, err = null;
    try { val = await io.async(step.value); } catch (e) { err = e; }
    step = err ? gen.throw(err) : gen.next(val);
  }
  return step.value;
}

export { ReplaySignal, blob as makeBlob };
