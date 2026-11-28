// Synchronous access to the PGlite worker: post a message, block on Atomics.wait until the
// worker answers, read the answer off the port. Only for tests.
var wt = require('worker_threads');
var path = require('path');

var bridge = null;
function start() {
  if (bridge) return bridge;
  var sab = new SharedArrayBuffer(4), int32 = new Int32Array(sab);
  var ch = new wt.MessageChannel();
  var supabaseDir = path.join(__dirname, '..', '..', 'supabase');
  var migrations = [path.join(supabaseDir, 'migrations', '20261109120000_init.sql')];
  var worker = new wt.Worker(path.join(__dirname, 'pg-worker.mjs'), {
    workerData: { sab: sab, port: ch.port2, supabaseDir: supabaseDir, migrations: migrations },
    transferList: [ch.port2]
  });
  worker.unref();
  ch.port1.unref && ch.port1.unref();
  function call(msg) {
    Atomics.store(int32, 0, 0);
    ch.port1.postMessage(msg);
    var r = Atomics.wait(int32, 0, 0, 120000);
    if (r === 'timed-out') throw new Error('pg worker timed out');
    var got = wt.receiveMessageOnPort(ch.port1);
    if (!got) throw new Error('pg worker sent nothing');
    var m = got.message;
    if (!m.ok) { var e = new Error(m.error); e.code = m.code; throw e; }
    return m.v;
  }
  bridge = { call: call, worker: worker, stats: { queries: 0, roundTrips: 0 } };
  return bridge;
}

function openDb() {
  var b = start();
  var id = b.call({ t: 'open' }).id;
  return {
    id: id,
    qs: function (list) { b.stats.roundTrips++; b.stats.queries += list.length; return b.call({ t: 'qs', id: id, list: list }).rows; },
    exec: function (sql) { return b.call({ t: 'exec', id: id, sql: sql }); },
    close: function () { b.call({ t: 'close', id: id }); },
    stats: b.stats
  };
}
module.exports = { openDb: openDb };
