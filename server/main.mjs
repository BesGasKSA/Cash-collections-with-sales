// Keeps the API answering while it is updated (2027-01-02). A fresh server is slow for about two minutes: it
// loads every table and works every screen out again while every open phone asks for all of them, and some
// requests gave up. So this small process holds the address, and runs server.mjs under it:
//   systemctl reload (SIGHUP)  starts the new version beside the old one. The new one opens every screen for itself,
//                              then takes over; the old one finishes what it holds and leaves. If the new one does not
//                              come up, the old one simply stays.
//   systemctl restart          stops everything and starts again (needed when .env or this file changes)
// The two may run together for a while: every save takes the database's own lock, and only one of them keeps the timetable.
import cluster from 'node:cluster';
import { fileURLToPath } from 'node:url';

const READY_MS = Number(process.env.READY_MS) || 240000;
const say = (...a) => console.log('[main]', ...a);
cluster.schedulingPolicy = cluster.SCHED_RR;
cluster.setupPrimary({ exec: fileURLToPath(new URL('./server.mjs', import.meta.url)) });

let active = null, next = null, timer = null, stopping = false, again = false, quick = 0;
const tell = (w, m) => { try { if (w && w.isConnected()) w.send(m); } catch { /* it has gone */ } };

function start(standby) {
  const w = cluster.fork({ UNDER_MAIN: '1', STANDBY: standby ? '1' : '' });
  w.born = Date.now();
  w.on('message', (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ready' && w === next) takeOver(w);
    if (m.t === 'retired' && w.heir) { clearTimeout(w.ack); tell(w.heir, { t: 'go', tick: m.tick || '', paper: !!m.paper }); w.told = true; }
  });
  w.on('exit', (code, sig) => gone(w, code, sig));
  return w;
}
function takeOver(w) {
  clearTimeout(timer); next = null;
  const old = active; active = w;
  say('new server ready after ' + Math.round((Date.now() - w.born) / 1000) + ' s, taking over');
  if (old && !old.isDead()) {
    old.heir = w; tell(old, { t: 'retire' });
    // an old one that does not answer must not leave the timetable with nobody
    old.ack = setTimeout(() => { if (!old.told) { old.told = true; tell(w, { t: 'go', tick: '' }); } }, 5000);
  } else tell(w, { t: 'go', tick: '' });
  if (again) { again = false; renew(); }
}
function gone(w, code, sig) {
  if (stopping) { if (!Object.keys(cluster.workers).length) process.exit(0); return; }
  if (w === next) { clearTimeout(timer); next = null; console.error('[main] the new server did not start (' + (sig || code) + '); the old one stays'); if (again) { again = false; renew(); } return; }
  if (w.heir) { clearTimeout(w.ack); if (!w.told) { w.told = true; tell(w.heir, { t: 'go', tick: '' }); } tell(w.heir, { t: 'alone' }); return; }
  if (w !== active) return;
  // the one answering died: another at once, slower each time if it keeps dying
  quick = Date.now() - w.born < 30000 ? quick + 1 : 0;
  const wait = Math.min(quick * 2000, 20000);
  console.error('[main] the server stopped (' + (sig || code) + '), starting another' + (wait ? ' in ' + wait / 1000 + ' s' : ''));
  active = null; setTimeout(() => { if (!stopping && !active) active = start(false); }, wait);
}
function renew() {
  if (stopping) return;
  if (next) { again = true; return; }                        // one at a time; the last request is not lost
  if (Object.keys(cluster.workers).length > 1) { say('the previous server is still finishing; trying again shortly'); setTimeout(renew, 3000); return; }
  say('starting the new server beside the old one');
  const w = next = start(true);
  timer = setTimeout(() => { if (next === w) { console.error('[main] the new server was not ready in time; the old one stays'); w.process.kill('SIGKILL'); } }, READY_MS);
}
process.on('SIGHUP', renew);
process.on('message', (m) => { if (m === 'reload') renew(); if (m === 'stop') stop(); });   // the same, for the tests on Windows
function stop() {
  if (stopping) return; stopping = true; clearTimeout(timer);
  const all = Object.values(cluster.workers); if (!all.length) process.exit(0);
  for (const w of all) { tell(w, { t: 'stop' }); }
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, stop);
active = start(false);
