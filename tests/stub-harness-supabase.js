/**
 * The same interface as stub-harness.js (buildContext() -> ctx with every .gs name, plus
 * ctx._debug), but the Apps Script host is the Supabase port: the generated module bundle
 * (no node:vm), the engine's service shims, and real Postgres (PGlite, the actual migration)
 * behind them.
 *
 *  - ctx.route_(payload) runs as one request through the production driver (runRequest):
 *    a transaction (repeatable-read read-only for read actions, the advisory lock for the
 *    rest), snapshots refreshed from Postgres, replay on a missing table / answer / file /
 *    lock, one flush of every buffered write, commit, then mail.
 *  - Direct calls the tests make outside route_ (ctx.writeRow, ctx.sendMail_ ...) run in an
 *    "ambient" session whose needs are met on the spot and whose writes are flushed to
 *    Postgres, in one transaction, just before the next request.
 * Run: node tests/run-supabase.js
 */
var path = require('path');
var build = require('../tools/build-edge-bundle.js');
build.build();
var bundle = require('../supabase/functions/api/_gen/gs-bundle.js');
var core = require('../supabase/functions/api/engine/core.js');
var st = require('../supabase/functions/api/engine/statements.js');
var syncPg = require('./supabase/sync-pg.js');

var STATS = { requests: 0, attempts: 0, replays: 0, restarts: 0, ambientFlushes: 0, readRequests: 0 };

function buildContext() {
  var db = syncPg.openDb();
  var mailLog = [];
  var urlFetch = { log: [], responder: function () { return { code: 404, body: '{}' }; } };
  var translate = { log: [], fail: false };
  var storage = new Map();
  var triggers = { list: [] };

  var eng = core.createEngine({
    sentLog: mailLog,
    debug: process.env.SUPA_DEBUG ? function (m, o) { console.error('[engine] ' + m + ' ' + JSON.stringify(o)); } : null,
    triggers: triggers,
    translate: function (text, from, to) {
      translate.log.push({ text: text, from: from, to: to });
      if (translate.fail) throw new Error('Service invoked too many times: translate');
      return String(text).split('\n').map(function (l) { return to.toUpperCase() + ':' + l; }).join('\n');
    },
    // As in production, the two secrets come from the function's environment, never from
    // app.settings (its CHECK refuses them): a random SECRET per context, and the tests'
    // own writes to GRAPH_CLIENT_SECRET land in that environment too (see scriptProps below).
    envProps: { SECRET: require('crypto').randomBytes(36).toString('hex') },
    secretKeys: ['SECRET', 'GRAPH_CLIENT_SECRET']
  });
  var ENV_KEYS = { SECRET: 1, GRAPH_CLIENT_SECRET: 1 };

  function doFetch(reqs, tag) {
    if (tag === 'all') urlFetch.fetchAllCalls = (urlFetch.fetchAllCalls || 0) + 1;
    return reqs.map(function (q) {
      var opts = q.options || {};
      urlFetch.log.push({ url: q.url, options: opts });
      var r = urlFetch.responder(q.url, opts);
      return { code: r.code, body: r.body, headers: r.headers || {} };
    });
  }
  function fileFromStorage(id) {
    var rows = db.qs([{ sql: st.COMMON.fileGet, params: [id] }])[0];
    if (!rows.length || !storage.has(rows[0].path)) return null;
    var m = rows[0];
    return { id: id, name: m.name, mime: m.mime, bytes: storage.get(m.path), path: m.path };
  }
  var io = {
    sync: function (op) {
      if (op.op === 'qs') return db.qs(op.list);
      if (op.op === 'fetch') return doFetch(op.reqs, op.tag);
      if (op.op === 'filePut') { storage.set(op.path, Buffer.from(op.bytes)); return true; }
      if (op.op === 'fileGet') return storage.has(op.path) ? storage.get(op.path) : null;
      if (op.op === 'mail') return true;   // the driver appends it to mailLog (sentLog)
      throw new Error('unknown op ' + op.op);
    }
  };

  // ---- ambient session (direct calls) ----
  function ambientCtx() {
    var res = db.qs([{ sql: st.COMMON.meta }, { sql: st.COMMON.settings }, { sql: st.COMMON.kvLive }, { sql: st.COMMON.txCounters }]);
    var meta = {}; res[0].forEach(function (r) { meta[r.name] = { kind: r.kind, rev: String(r.rev), gen: String(r.gen), tomb_floor: String(r.tomb_floor) }; });
    var settings = {}; res[1].forEach(function (r) { settings[r.key] = r.value; });
    var kv = {}; res[2].forEach(function (r) { kv[r.key] = { v: r.value, exp: Number(r.exp) }; });
    var tx = {}; res[3].forEach(function (r) { tx[r.prefix + '_' + r.year] = Number(r.n); });
    return { mode: 'write', meta: meta, settings: settings, kv: kv, tx: tx };
  }
  var ambient = null;
  var inline = {
    loadTable: function (name, c) { core.runSync(core.refreshTables(eng, [name], c.meta), io); return eng.store.get(name).rows.slice(); },
    fetch: doFetch,
    file: fileFromStorage,
    mail: function (m) { mailLog.push(m); }
  };
  eng.ambient = function () {
    ambient = new core.Session(eng, ambientCtx(), { lockMode: 'held', memo: { fetch: new Map(), files: new Map() }, inline: inline });
    return ambient;
  };
  function flushAmbient() {
    var s = ambient; ambient = null;
    if (eng.cur === s) eng.cur = null;
    if (!s) return;
    var plan = core.flushPlan(s);
    s.uploads.forEach(function (f) { storage.set(f.path, Buffer.from(f.bytes)); });
    if (!plan.list.length && !s.localPut.size && !s.localDel.size) return;
    STATS.ambientFlushes++;
    var res = db.qs([{ sql: st.COMMON.begin }, { sql: st.COMMON.role }].concat(plan.list).concat([{ sql: st.COMMON.commit }])).slice(2);
    // same bookkeeping as a request's commit
    for (var i = 0; i < plan.after.length; i++) {
      var a = plan.after[i]; if (!a) continue;
      if (a.drop) { eng.store.drop(a.drop); continue; }
      var r = res[i] && res[i][0];
      if (a.invalidate || !r) { eng.store.drop(a.name); continue; }
      eng.store.set(a.name, { rev: String(r.rev), gen: String(r.gen), rows: a.rows });
    }
    s.localPut.forEach(function (e, k) { eng.local.put(k, e.v, e.ttl); });
    s.localDel.forEach(function (k) { eng.local.del(k); });
  }

  var gs = bundle.createGs(eng.G);
  var readActions = null;
  function isRead(action) {
    if (!readActions) { readActions = {}; Object.keys(gs.CACHEABLE_READ_ACTIONS_ || {}).forEach(function (k) { readActions[k] = 1; }); }
    return !!(action && (readActions[action] || /^(get|list)[A-Z]/.test(action)));
  }
  function routeWrapped(payload) {
    flushAmbient();
    var action = payload && typeof payload.action === 'string' ? payload.action : null;
    var mode = isRead(action) ? 'read' : 'write';
    var out = core.runSync(core.runRequest(eng, { action: action, mode: mode, invoke: function () { return gs.route_(payload); } }), io);
    STATS.requests++; STATS.attempts += out.attempts; STATS.replays += out.attempts - 1;
    if (out.mode !== mode) STATS.restarts++;
    if (out.mode === 'read') STATS.readRequests++;
    if (out.threw) throw out.error;
    return out.result;
  }

  // ctx: every top-level .gs name, live; route_ goes through the driver
  var ctx = {};
  bundle.GS_NAMES.concat(Object.keys(eng.G)).forEach(function (n) {
    if (n === 'route_') return;
    Object.defineProperty(ctx, n, { enumerable: true, configurable: true, get: function () { return gs[n]; }, set: function (v) { gs[n] = v; } });
  });
  Object.defineProperty(ctx, 'route_', { enumerable: true, configurable: true, get: function () { return routeWrapped; }, set: function (v) { gs.route_ = v; } });

  function S() { return eng.cur || eng.ambient(); }
  var scriptProps = new Proxy({}, {
    get: function (t, k) { if (typeof k !== 'string') return undefined; var v = S().getProp(k); return v === null ? undefined : v; },
    set: function (t, k, v) {
      if (ENV_KEYS[k]) { if (v === undefined) delete eng.envProps[k]; else eng.envProps[k] = String(v); return true; }
      if (v === undefined) S().delProp(k); else S().setProp(k, v); return true;
    },
    deleteProperty: function (t, k) { if (ENV_KEYS[k]) delete eng.envProps[k]; else S().delProp(k); return true; },
    has: function (t, k) { return S().getProp(k) !== null; },
    ownKeys: function () { return Object.keys(S().allProps()); },
    getOwnPropertyDescriptor: function (t, k) { var v = S().getProp(k); return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true }; }
  });
  function cacheKeys() {
    var s = S(), keys = new Set(eng.local.keys());
    Object.keys(s.ctx.kv).forEach(function (k) { keys.add(k); });
    s.kvPut.forEach(function (e, k) { keys.add(k); }); s.localPut.forEach(function (e, k) { keys.add(k); });
    return Array.from(keys).filter(function (k) { return s.cacheGet(k) !== null; });
  }
  var cache = new Proxy({}, {
    get: function (t, k) { if (typeof k !== 'string') return undefined; var v = S().cacheGet(k); return v === null ? undefined : v; },
    set: function (t, k, v) { S().cachePut(k, v, 600); return true; },
    deleteProperty: function (t, k) { S().cacheDel(k); return true; },
    ownKeys: cacheKeys,
    getOwnPropertyDescriptor: function (t, k) { var v = S().cacheGet(k); return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true }; }
  });
  var spreadsheet = eng.G.SpreadsheetApp.getActiveSpreadsheet();
  var sheets = new Proxy({}, {
    get: function (t, k) { return typeof k === 'string' ? spreadsheet.getSheetByName(k) || undefined : undefined; },
    ownKeys: function () { return spreadsheet.getSheets().map(function (h) { return h.getName(); }); },
    getOwnPropertyDescriptor: function (t, k) { var h = spreadsheet.getSheetByName(k); return h ? { value: h, enumerable: true, configurable: true } : undefined; }
  });

  ctx._debug = {
    sheets: sheets, scriptProps: scriptProps, cache: cache, mailLog: mailLog, urlFetch: urlFetch, translate: translate,
    svcCalls: eng.svc, lock: eng.lockView, triggers: triggers,
    supabase: { eng: eng, db: db, flushAmbient: flushAmbient, storage: storage, stats: STATS }
  };
  // `delete ctx.X` on a script name clears it in the script (as on the vm context of
  // stub-harness.js) and keeps the link, so a later `ctx.X = ...` still reaches the code
  return new Proxy(ctx, {
    deleteProperty: function (t, k) {
      var d = Object.getOwnPropertyDescriptor(t, k);
      if (d && d.set) { d.set(undefined); return true; }
      return delete t[k];
    }
  });
}

module.exports = {
  buildContext: function () { var c = buildContext(); c.PURCHASE_GATE_FROM_ = '2099-01-01';
    // admin and finance must use two-step sign-in (Code.gs TFA_REQUIRED_ROLES_). Off in the test builds, which sign in as
    // admin hundreds of times with a password; tests/run.js turns it on for its own section, BGC_TFA_REQUIRED=1 for the mock
    c.TFA_REQUIRED_ROLES_ = process.env.BGC_TFA_REQUIRED ? ['admin', 'finance'] : []; return c; },
  STATS: STATS
};
