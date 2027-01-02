// Best Gas cash collection: the API server that replaces the Apps Script web app.
//
// The same request contract as the /exec URL (POST text/plain JSON -> JSON, GET = warm-up ping),
// the same 11 .gs files, unchanged, run by the engine (supabase/functions/api/engine/core.js) over
// Supabase Postgres. It runs as one always-on Node process (an Oracle Cloud Always Free VM in
// Jeddah), so the whole company's tables stay in memory and a request reads only rows changed since.
//
// What Google gave the old backend for free still comes from Google, through a small Apps Script
// "bridge" web app (bridge/Bridge.gs): sending mail, keeping slip photos in the existing Drive
// folder, Google Translate for new names, and the nightly backup of every table into a Sheet.
//
// Environment (server/.env.example lists them):
//   DATABASE_URL     Supabase session pooler URL (port 5432; free projects are IPv6-only direct)
//   APP_SECRET       the SECRET script property, copied by the owner: tokens and passwords keep working
//   GRAPH_CLIENT_SECRET  optional, only if mail goes through Microsoft Graph
//   BRIDGE_URL, BRIDGE_SECRET   the bridge's /exec URL and its shared secret
//   CRON_SECRET      not needed by the built-in schedule; guards POST /cron/<job> for a manual run
//   PORT (8080), ALLOWED_ORIGINS (comma list), MAIL_OFF=1 (log instead of send: the parallel run)
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { timingSafeEqual, createHash, createHmac, randomBytes } from 'node:crypto';
import postgres from 'postgres';
import * as core from '../supabase/functions/api/engine/core.js';
import { COMMON, TABLE, SHEET_NAMES } from '../supabase/functions/api/engine/statements.js';
import * as bundle from '../supabase/functions/api/_gen/gs-bundle.js';

const env = process.env;
// under main.mjs: STANDBY warms up before it answers anyone, and only the one in charge keeps the timetable
const UNDER = env.UNDER_MAIN === '1' && !!process.send, STANDBY = UNDER && env.STANDBY === '1', BOOT = Date.now();
let inCharge = !STANDBY, retiring = false;
const need = (k) => { if (!env[k]) { console.error('missing ' + k); process.exit(1); } return env[k]; };
const PORT = Number(env.PORT || 8080);
const ORIGINS = (env.ALLOWED_ORIGINS || 'https://besgasksa.github.io,http://localhost:8903,https://localhost,capacitor://localhost,http://localhost')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAIL_OFF = env.MAIL_OFF === '1';
const BRIDGE = { url: env.BRIDGE_URL || '', secret: env.BRIDGE_SECRET || '' };
const MAX_BODY = 12 * 1024 * 1024;   // a slip photo travels as base64 inside the JSON (8,000,000 chars max)

// The engine sends JSON already as text ($1::jsonb); postgres.js would encode it again as a JSON string
const asText = (x) => typeof x === 'string' ? x : JSON.stringify(x);
export const PG_TYPES = {
  bigint: postgres.BigInt,
  jsonText: { to: 3802, from: [], serialize: asText, parse: (x) => x },
  jsonText114: { to: 114, from: [], serialize: asText, parse: (x) => x }
};
const sql = postgres(need('DATABASE_URL'), {
  max: Number(env.PG_POOL || (UNDER ? 6 : 8)),   // the pooler takes 15 in all: two servers overlap during an update
  idle_timeout: 60, connect_timeout: 15,
  prepare: false,               // the pooler does not keep prepared statements
  types: PG_TYPES, transform: { undefined: null }
});

// ---------- the engine ----------
const envProps = { SECRET: need('APP_SECRET') };
if (env.GRAPH_CLIENT_SECRET) envProps.GRAPH_CLIENT_SECRET = env.GRAPH_CLIENT_SECRET;
// the sign-in key of its own (Code.gs tokenKey_): set at the switch-over, so tokens made with SECRET stop working
if (env.TOKEN_SECRET) envProps.TOKEN_SECRET = env.TOKEN_SECRET;
// where Meta fetches the chatbot's picture card (WhatsApp.gs waCardUrl_; the route GET /wa-card/<id>.png below)
envProps.WA_CARD_URL = env.WA_CARD_URL || 'https://207-127-101-146.sslip.io/wa-card';
// the card links' signing key, derived from the app secret: stable across restarts, never sent anywhere
envProps.WA_CARD_KEY = createHash('sha256').update('wa-card|' + envProps.SECRET).digest('hex');
const eng = core.createEngine({
  envProps, secretKeys: ['SECRET', 'GRAPH_CLIENT_SECRET', 'TOKEN_SECRET'],
  bridge: BRIDGE.url ? BRIDGE : null,
  driveFallback: true,   // slips saved before the move stay in Drive, read through the bridge
  mailQuota: 1500,
  // the tables held in memory: 66 million characters on 2 Jan 2027 and growing by about 15 a month. Past the budget, whole
  // tables are dropped and read again, with every save waiting for them. The VM has 12 GB.
  snapshotBudget: (Number(env.SNAPSHOT_MB) || 320) * 1024 * 1024,
  console: { log: () => {}, info: () => {}, warn: (...a) => console.warn('[gs]', ...a), error: (...a) => console.error('[gs]', ...a) },
  debug: env.ENGINE_DEBUG ? (m, o) => console.error('[engine]', m, JSON.stringify(o).slice(0, 500)) : null
});

// read actions run in a read-only snapshot transaction, in parallel with everything; the engine
// moves one to a write transaction by itself if it turns out to need the lock
let readSet = null;
// Screens and checks that only read but are not named get.../list... (2027-01-02): each one took the company-wide
// save lock, so a slow report held up every save in the company, over 30 seconds at times. A list entry is safe by
// construction: a read that turns out to write something starts again with the lock (core.js guardWrite).
const READS = new Set(['whoami', 'bootstrap', 'twofaStatus', 'adminGetPushConfig', 'adminDiscoverOdoo', 'odooVariance', 'odooPurchVsSold',
  'odooPurchVsSoldLines', 'myPendingActions', 'redFlags', 'globalSearch', 'collectionsData', 'collectorLedger', 'collectionReports',
  'dataHealthCheck', 'adminWhatsAppUse', 'waPairStatus', 'stockCountPreview', 'purchaseDayStatus', 'firstDataDay', 'baseRecordsPlan',
  'suggestCustomerCompanies', 'companyStatement', 'inventorySetupProposal', 'inventorySetupPreview', 'branchDayStatus',
  'missingEntryBranches', 'areaBulkBatchDetail', 'areaBatchRows', 'archiveRangePreview', 'archiveBackupList', 'traceNumber',
  'inviteInfo', 'signInCities', 'verifyContract']);
// a preview (dryRun exactly true) writes nothing and takes no lock in the .gs code either (Code.gs dryRun_); it is
// learned under its own name, or the real save would teach it to take the lock
const PREVIEWS = new Set(['importDailyEntries', 'createHandoff', 'recordDeposit', 'bulkSubmitAreaBatch']);
function isRead(action) {
  if (!readSet) { const g = bundle.createGs(eng.G); readSet = new Set(Object.keys(g.CACHEABLE_READ_ACTIONS_ || {})); }
  return !!(action && (readSet.has(action) || READS.has(action) || /^(get|list)[A-Z]/.test(action)));
}

function plain(v) { return typeof v === 'bigint' ? v.toString() : v instanceof Date ? v.toISOString() : v; }

async function bridgeCall(body, timeoutMs) {
  if (!BRIDGE.url) throw new Error('bridge_not_configured');
  const r = await fetch(BRIDGE.url, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, redirect: 'follow',
    body: JSON.stringify(Object.assign({ secret: BRIDGE.secret }, body)), signal: AbortSignal.timeout(timeoutMs || 60000)
  });
  const j = await r.json().catch(() => null);
  if (!j || !j.ok) throw new Error('bridge_' + (j && j.error || r.status));
  return j;
}

// One request = one connection held from BEGIN to COMMIT (the engine's statements span yields)
function ioFor(conn) {
  return {
    async async(op) {
      if (op.op === 'qs') {
        // every statement of the batch goes out at once on this one connection (postgres.js pipelines
        // them in order): one network round trip instead of one per statement, which is what a
        // database 44 ms away costs. If one fails the transaction is aborted and the first error is raised.
        const settled = await Promise.allSettled(op.list.map((s) => conn.unsafe(s.sql, s.params || [])));
        const bad = settled.find((r) => r.status === 'rejected');
        if (bad) throw bad.reason;
        return settled.map((r) => Array.from(r.value, (row) => { const o = {}; for (const k of Object.keys(row)) o[k] = plain(row[k]); return o; }));
      }
      if (op.op === 'fetch') {
        return Promise.all(op.reqs.map(async (q) => {
          const r = await fetch(q.url, { method: q.method || 'GET', headers: q.headers, body: q.body, redirect: 'follow', signal: AbortSignal.timeout(q.url.startsWith('https://api.anthropic.com/') ? 120000 : 30000) });
          const headers = {}; r.headers.forEach((v, k) => { headers[k] = v; });
          return { code: r.status, body: await r.text(), headers };
        }));
      }
      if (op.op === 'mail') {
        if (MAIL_OFF) { console.log('[mail off] to ' + op.msg.to + ': ' + op.msg.subject); return true; }
        await bridgeCall({ op: 'mail', msg: op.msg }, 30000);
        return true;
      }
      if (op.op === 'filePut') {
        await bridgeCall({ op: 'filePut', path: op.path, mime: op.mime, b64: Buffer.from(op.bytes).toString('base64') }, 90000);
        return true;
      }
      if (op.op === 'fileGet') {
        const j = await bridgeCall({ op: 'fileGet', path: op.path }, 90000).catch(() => null);
        return j && j.b64 ? { bytes: Buffer.from(j.b64, 'base64'), name: j.name || null, mime: j.mime || null } : null;
      }
      throw new Error('unknown op ' + op.op);
    }
  };
}

// e: the Apps Script event; entry: 'doPost' | 'doGet' | a scheduled function name
async function runGs(entry, e, action, mode, maxAttempts) {
  const conn = await sql.reserve();
  try {
    const out = await core.runAsync(core.runRequest(eng, {
      action: action || entry, mode, maxAttempts,
      // fresh globals on every attempt, as every Apps Script execution starts with
      invoke() { const gs = bundle.createGs(eng.G); return gs[entry](e); }
    }), ioFor(conn));
    if (out.threw) throw out.error;
    return out.result;
  } finally {
    conn.release();
  }
}

// The WhatsApp assistant: the webhook only queues a question (it holds the write lock); each one is answered
// here afterwards, one at a time, in read mode (Claude may take a minute), then audited in write mode.
let waAiChain = Promise.resolve();

// A voice note (2026-12-08): the .gs fetch path carries text only, so the audio is fetched from Meta and
// transcribed by OpenAI here. The keys come from the script properties through waVoiceCreds_ (read mode).
const WA_VOICE_MAX_BYTES = 20 * 1024 * 1024;       // OpenAI's own limit is 25 MB; a WhatsApp voice note is far smaller
const WA_STT_MODELS = ['gpt-4o-transcribe', 'whisper-1'];
async function waTranscribe(job) {
  const cr = await runGs('waVoiceCreds_', null, 'waVoice', 'read');
  if (!cr || !cr.ok) throw new Error('voice_off');
  const meta = await fetch(cr.graph + encodeURIComponent(job.audioId), { headers: { Authorization: 'Bearer ' + cr.token }, signal: AbortSignal.timeout(30000) });
  if (!meta.ok) throw new Error('media_meta_' + meta.status);
  const mj = await meta.json();
  if (!mj || !mj.url) throw new Error('media_no_url');
  if (Number(mj.file_size) > WA_VOICE_MAX_BYTES) throw new Error('voice_too_big');
  const media = await fetch(mj.url, { headers: { Authorization: 'Bearer ' + cr.token }, signal: AbortSignal.timeout(60000) });
  if (!media.ok) throw new Error('media_get_' + media.status);
  const bytes = Buffer.from(await media.arrayBuffer());
  if (!bytes.length || bytes.length > WA_VOICE_MAX_BYTES) throw new Error('voice_size');
  const mime = String(mj.mime_type || job.mime || 'audio/ogg').split(';')[0].trim();
  const ext = /mpeg|mp3/.test(mime) ? 'mp3' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : /webm/.test(mime) ? 'webm' : 'ogg';
  let last = '';
  for (const model of WA_STT_MODELS) {
    const fd = new FormData();
    fd.append('file', new Blob([bytes], { type: mime }), 'voice.' + ext);
    fd.append('model', model);
    fd.append('response_format', 'json');
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + cr.key }, body: fd, signal: AbortSignal.timeout(120000) });
    if (r.ok) { const j = await r.json(); return String(j && j.text || '').trim().slice(0, 1500); }
    last = 'stt_' + model + '_' + r.status;
    if (r.status === 401 || r.status === 429) break;   // a wrong key or no credit: the other model fails the same way
  }
  throw new Error(last || 'stt_failed');
}

function waAiQueue(job) {
  waAiChain = waAiChain.then(async () => {
    try {
      if (job && job.voice && job.audioId) {
        try { job = Object.assign({}, job, { text: await waTranscribe(job) }); }
        catch (eV) { job = Object.assign({}, job, { text: '', sttError: String(eV && eV.message || eV).slice(0, 120) }); }
        if (!job.text) {
          await runGs('waAiFail_', Object.assign({}, job, { error: job.sttError || 'empty_voice' }), 'waAiFail', 'write');
          if (env.LOG_REQUESTS) console.log(new Date().toISOString(), 'waAi voice', job.sttError || 'empty');
          return;
        }
      }
      const res = await runGs('waAiAnswer_', job, 'waAi', 'read', 40)   // up to 7 model calls plus the tables and the chart: each new fetch is one replay;
      const files = res && Array.isArray(res.files) ? res.files : []; if (res) delete res.files;
      await runGs('waAiAudit_', res, 'waAiAudit', 'write');
      for (const f of files) await waFileSend(f);
      if (env.LOG_REQUESTS) console.log(new Date().toISOString(), 'waAi', res && res.ok, res && res.calls, res && res.error || '');
    } catch (err) {
      console.error(new Date().toISOString(), 'waAi', err && err.stack || err);
      try { await runGs('waAiFail_', Object.assign({}, job, { error: String(err && err.message || err).slice(0, 200) }), 'waAiFail', 'write'); }
      catch (e2) { console.error(new Date().toISOString(), 'waAiFail', e2 && e2.stack || e2); }
    }
  });
}

// The app's own assistant (WhatsApp.gs actionAssistantAsk_): `run` is the server's word, never the caller's.
let appAiRun = 0; const appAiWait = [];   // two at a time: each holds a database connection until the model has answered
async function appAssistant(body) {
  let o; try { o = JSON.parse(body); } catch { return body; }
  if (!o || !o.ok || !o.run) return body;
  const job = o.run; delete o.run;
  let out = null;
  if (appAiRun >= 2) await new Promise(r => appAiWait.push(r)); else appAiRun++;
  try { out = await runGs('waAiAnswer_', job, 'appAi', 'read', 40); } catch (e) { console.error(new Date().toISOString(), 'appAi', e && e.message || e); }
  finally { const nx = appAiWait.shift(); if (nx) nx(); else appAiRun--; }
  try { await runGs('waAiAudit_', out || { app: true, userId: job.userId, lang: job.lang, error: 'failed' }, 'waAiAudit', 'write'); } catch { /* the answer still goes out */ }
  if (!out || !out.ok) return JSON.stringify(Object.assign(o, { ok: false, error: 'ai_failed' }));
  return JSON.stringify(Object.assign(o, { ai: true, intent: 'ai', text: out.text, chart: out.chart || null }));
}

// a bank slip sent on WhatsApp (WhatsApp.gs waSlipIn_): downloaded here, kept as the person's slip, then the assistant
// is asked to offer the deposit with Confirm / Cancel. Runs on the assistant's chain, so the answer follows the slip.
const WA_SLIP_MAX_BYTES = 5 * 1024 * 1024;
function waSlipQueue(job) {
  waAiChain = waAiChain.then(async () => {
    let fail = '';
    try {
      const cr = await runGs('waMediaCreds_', null, 'waSlip', 'read');
      if (!cr || !cr.ok) throw new Error('off');
      const meta = await fetch(cr.graph + encodeURIComponent(job.mediaId), { headers: { Authorization: 'Bearer ' + cr.token }, signal: AbortSignal.timeout(30000) });
      if (!meta.ok) throw new Error('media_meta_' + meta.status);
      const mj = await meta.json();
      if (!mj || !mj.url || Number(mj.file_size) > WA_SLIP_MAX_BYTES) throw new Error('media_no_url_or_big');
      const media = await fetch(mj.url, { headers: { Authorization: 'Bearer ' + cr.token }, signal: AbortSignal.timeout(60000) });
      if (!media.ok) throw new Error('media_get_' + media.status);
      const bytes = Buffer.from(await media.arrayBuffer());
      if (!bytes.length || bytes.length > WA_SLIP_MAX_BYTES) throw new Error('slip_size');
      const mime = String(mj.mime_type || job.mime || 'image/jpeg').split(';')[0].trim();
      const r = await runGs('waSlipIn_', Object.assign({}, job, { b64: bytes.toString('base64'), mime }), 'waSlip', 'write');
      if (!r || !r.ok) throw new Error(r && r.error || 'slip_failed');
    } catch (err) { fail = String(err && err.message || err).slice(0, 120); console.error(new Date().toISOString(), 'wa-slip', fail); }
    if (env.LOG_REQUESTS) console.log(new Date().toISOString(), 'wa-slip', fail || 'kept');
    const note = fail ? '[The person sent a bank slip photo in this chat but it could not be saved (' + fail + '). Tell them briefly and ask them to send it again or attach it in the app.]'
      : '[The person just sent a photo of a bank deposit slip in this chat; it is saved as their slip. Caption: "' + String(job.caption || '').replace(/"/g, "'") + '". Check my_cash for the cash they hold, read the bank reference from the caption or ask for it, then use propose_action record_deposit with the amount they hold. Keep it to two or three lines.]';
    waAiQueue({ userId: job.userId, from: job.from, lang: job.lang, text: note });
  });
}

// ---------- HTTP ----------
function corsHeaders(req) {
  const o = req.headers.origin;
  const h = { 'Vary': 'Origin' };
  if (o && ORIGINS.includes(o)) { h['Access-Control-Allow-Origin'] = o; h['Access-Control-Allow-Methods'] = 'GET, POST'; h['Access-Control-Allow-Headers'] = 'Content-Type'; h['Access-Control-Max-Age'] = '86400'; }
  return h;
}
function send(req, res, code, text, extra) {
  const h = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, corsHeaders(req), extra || {});
  let body = Buffer.from(text, 'utf8');
  if (body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { body = zlib.gzipSync(body, { level: 6 }); h['Content-Encoding'] = 'gzip'; }
  h['Content-Length'] = body.length;
  res.writeHead(code, h); res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(new Error('too_large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}
function secretOk(given, want) {
  if (!want || !given) return false;
  const a = createHash('sha256').update(String(given)).digest(), b = createHash('sha256').update(String(want)).digest();
  return timingSafeEqual(a, b);
}
const contentOf = (r) => (r && typeof r.getContent === 'function') ? r.getContent() : JSON.stringify(r);

// the chatbot's picture card: the link carries the figures, signed by WhatsApp.gs waCardUrl_ with
// WA_CARD_KEY; a link older than a day or with a wrong signature draws nothing. Drawn once and kept 15
// minutes (Meta may fetch twice). The renderer loads on first use, so the API starts even without it.
let waCardMod = null;
// the animated report (WhatsApp.gs waVideoQueue_): made after the reply has gone, one at a time, kept 30 minutes
// under a random id Meta fetches once; then sent through WhatsApp.gs waSendVideo_. A failure only costs the video.
let waVideoMod = null, waVideoChain = Promise.resolve();
const waVideos = new Map();  // id -> {buf, at}
function waVideoQueue(job) {
  waVideoChain = waVideoChain.then(async () => {
    const t0 = Date.now();
    try {
      for (const [k, v] of waVideos) if (Date.now() - v.at > 1800000) waVideos.delete(k);
      waVideoMod = waVideoMod || await import('./wa-video.mjs');
      const buf = await waVideoMod.videoMp4(job.spec || {});
      if (!buf) return;
      const id = randomBytes(16).toString('hex');
      waVideos.set(id, { buf, at: Date.now() });
      if (waVideos.size > 60) waVideos.delete(waVideos.keys().next().value);
      const r = await runGs('waSendVideo_', { to: job.to, link: envProps.WA_CARD_URL + '/v/' + id + '.mp4', caption: job.caption }, 'waVideo', 'read');
      console.log(new Date().toISOString(), 'wa-video', buf.length, (Date.now() - t0) + 'ms', r && r.ok ? 'sent' : 'refused ' + (r && (r.code || r.error) || ''));
    } catch (err) { console.error(new Date().toISOString(), 'wa-video', err && err.message || err); }
  });
}
// The WhatsApp work after Meta got its 200. A run still going after 100 s is logged and left behind, so one
// stuck report never holds up the next message.
async function waWork(text, sig, t0) {
  const lim = new Promise((ok) => setTimeout(() => ok('timeout'), 100000));
  const job = (async () => {
    const r = await runGs('doPost', { postData: { contents: text, type: 'application/json' }, parameter: { wa: '1' }, headers: { 'x-hub-signature-256': sig } }, 'waWebhook', 'write', 40);   // a report reply reads many tables and sends several messages: each new one is a replay
    let o = null; try { o = JSON.parse(contentOf(r)); } catch (eJ) { /* no jobs */ }
    if (o && Array.isArray(o.ai)) for (const job of o.ai) waAiQueue(job);
    if (o && Array.isArray(o.vid)) for (const job of o.vid) waVideoQueue(job);
    if (o && Array.isArray(o.slip)) for (const job of o.slip) waSlipQueue(job);
    if (o && Array.isArray(o.pages)) for (const job of o.pages) waPdfQueue(job);
    return 'ok';
  })().catch((err) => { console.error(new Date().toISOString(), 'whatsapp', err && err.stack || err); return 'error'; });
  const how = await Promise.race([job, lim]);
  if (how === 'timeout') console.error(new Date().toISOString(), 'whatsapp still running after 100 s');
  if (env.LOG_REQUESTS) console.log(new Date().toISOString(), 'whatsapp', how, (Date.now() - t0) + 'ms');
}
// Meta's delivery reports, counted once a minute against the 1,000 free messages of the month (WhatsApp.gs
// waCountHooks_, which checks each signature). Never one by one: each run holds the company-wide write lock.
let waReports = [];
function waCountLater(text, sig) { if (/"status"\s*:\s*"(delivered|read)"/.test(text) && waReports.length < 3000) waReports.push({ text, sig }); }
async function waCountFlush() {
  if (!waReports.length) return;
  const calls = waReports.splice(0, 300);
  try { const r = await runGs('waCountHooks_', { calls }, 'waCount', 'write'); if (r && r.warned) console.log('whatsapp free messages: ' + r.n + ' used, admins told'); }
  catch (err) { waReports.unshift(...calls); console.error(new Date().toISOString(), 'wa-count', err && err.message || err); }
}
setInterval(waCountFlush, Number(env.WA_COUNT_MS) || 60000);
// the report picture again as a sharp PDF (WhatsApp.gs waPdfQueue_): made after the reply has gone, one at a time, in
// its own process (wa-pdf.mjs), so nobody using the app waits for it. A failure only costs the PDF: the picture is
// already in the chat. WA_PDF=off in .env stops them.
let waPdfChain = Promise.resolve(), waPdfWaiting = 0;
// the newspaper's cars come from Odoo (WhatsApp.gs waPaperAddCars_), asked here in the background just before drawing;
// whatever goes wrong there, the paper still goes without them
async function waPaperCars(job) {
  if (!job.cars) return job.spec;
  try {
    const r = await runGs('waPaperAddCars_', { userId: job.cars.userId, day: job.cars.day, place: job.cars.place, spec: job.spec }, 'waPaperCars', 'read', 40);
    if (r && r.error) console.error(new Date().toISOString(), 'wa-paper cars', r.error);
    return r && r.ok && r.spec || job.spec;
  } catch (err) { console.error(new Date().toISOString(), 'wa-paper cars', err && err.message || err); return job.spec; }
}
function waPdfQueue(job) {
  if (!job || !job.to || !job.spec) return;
  // an answer (job.msg) always goes, with its file or without it
  const words = () => runGs('waSendAnswerDoc_', { to: job.to, msg: job.msg }, 'waAnswer', 'read').catch((e) => console.error(new Date().toISOString(), 'wa-answer', e && e.message || e));
  if (env.WA_PDF === 'off') { if (job.msg) words(); return; }
  if (waPdfWaiting >= 20) { console.error(new Date().toISOString(), 'wa-pdf skipped, 20 waiting'); if (job.msg) words(); return; }
  waPdfWaiting++;
  waPdfChain = waPdfChain.then(async () => {
    const t0 = Date.now();
    try {
      const { pdfInOwnProcess } = await import('./wa-pdf.mjs');
      await waFileOut(job, await pdfInOwnProcess(await waPaperCars(job)), 'pdf', t0);
    } catch (err) {
      console.error(new Date().toISOString(), 'wa-pdf', err && err.message || err);
      // somebody tapped for this file and got no other answer (2026-12-28)
      if (job.msg) await words();
      else await runGs('waPdfFail_', { to: job.to, lang: job.lang }, 'waPdfFail', 'read').catch(() => {});
    }
    waPdfWaiting--;
  });
}
// a file the assistant was asked for (WhatsApp.gs send_file): built here after the answer, kept 30 minutes under a
// random id Meta fetches once, then sent through WhatsApp.gs waSendDoc_. A failure only costs the file.
let waFileMod = null;
const waFiles = new Map();   // id -> {buf, mime, at}
async function waFileSend(f) {
  const t0 = Date.now();
  try {
    waFileMod = waFileMod || await import('./wa-file.mjs');
    await waFileOut(f, waFileMod.fileOf(f), f.format === 'pdf' ? 'pdf' : 'xlsx', t0);
  } catch (err) { console.error(new Date().toISOString(), 'wa-file', err && err.message || err); }
}
// the 9 am newspaper (WhatsApp.gs waPaperStart_): one paper written and drawn for everyone who reads the same figures in
// the same language, then sent to each. One person's failure never stops the others.
async function waPaperMorning(opt) {
  const res = { sent: 0, failed: 0, none: 0, template: 0, document: 0 }, papers = new Map();
  const start = await runGs('waPaperStart_', opt || {}, 'cron:waPaper', 'write');
  if (!start || start.off || start.already) return Object.assign(res, start && { off: start.off, already: start.already });
  for (const p of start.people) {
    try {
      if (!papers.has(p.key)) {
        const w = await runGs('waPaperFor_', { userId: p.id }, 'waPaper', 'read', 40);
        let pdf = null;
        if (w && w.ok && w.spec) {
          const { pdfInOwnProcess } = await import('./wa-pdf.mjs');
          const spec = await waPaperCars(w);
          const turn = waPdfChain.then(() => pdfInOwnProcess(spec));   // in the same line as the chat's PDFs: one at a time
          waPdfChain = turn.catch(() => {});
          pdf = waFileKeep(await turn, 'pdf');
        }
        papers.set(p.key, { link: pdf, filename: w && w.filename });
      }
      const f = papers.get(p.key);
      if (!f.link) { res.none++; continue; }
      const r = await runGs('waSendPaper_', { userId: p.id, link: f.link, filename: f.filename }, 'waPaper', 'read');
      if (r && r.ok) { res.sent++; res[r.via]++; if (r.template) res.why = r.template; } else { res.failed++; res.why = r && (r.error || r.template); }
    } catch (err) { res.failed++; console.error(new Date().toISOString(), 'wa-paper', err && err.message || err); }
  }
  return res;
}
// the newspaper screen's sharp PDF: the signed-in person's own getNewspaper (session, permission and scope checked there),
// its cars, then the same drawing as the chat's, in the same line of one at a time
async function newspaperPdf(text) {
  const ask = async (action, more) => JSON.parse(contentOf(await runGs('doPost', { postData: { contents: JSON.stringify(Object.assign(JSON.parse(text), { action }, more)), type: 'text/plain' }, parameter: {} }, action, 'read', 40)));
  const w = await ask('getNewspaper');
  if (!w || !w.ok) return w || { ok: false, error: 'server_error' };
  if (!w.page) return { ok: false, error: 'no_data', token: w.token };
  if (waPdfWaiting >= 20) return { ok: false, error: 'busy', token: w.token };
  if (w.cars) {
    const c = await ask('getNewspaperCars', w.cars).catch(() => null);
    if (c && c.ok && c.blocks.length) {
      w.page.b.splice(w.cars.at, 0, { k: 'section', t: c.title, no: 0 }, ...c.blocks);
      if (c.story && w.page.b[0].k === 'lead') w.page.b[0].items.splice(3, 0, c.story);
      let no = 0; for (const b of w.page.b) if (b.k === 'section') b.no = ++no;
    }
  }
  waPdfWaiting++;
  try {
    const { pdfInOwnProcess } = await import('./wa-pdf.mjs');
    const turn = waPdfChain.then(() => pdfInOwnProcess(w.page)); waPdfChain = turn.catch(() => {});
    return { ok: true, b64: (await turn).toString('base64'), filename: w.filename, token: w.token };
  } finally { waPdfWaiting--; }
}
// the same newspaper by email at 8 (WhatsApp.gs paperMailStart_): one PDF per language, drawn as the chat's is, sent
// through the bridge as an attachment. Asked every quarter hour from 8 to noon and once after a start, and it sends only
// to those who have not had today's: a failed send or a server that was down at 8 is made good, nobody gets it twice.
let paperMailBusy = false, paperElsewhere = false;   // elsewhere: the server this one replaced is still sending them
async function paperMailMorning() {
  const res = { sent: 0, failed: 0, none: 0 };
  if (paperMailBusy) return Object.assign(res, { busy: true });
  paperMailBusy = true;
  try {
    const papers = new Map(), start = await runGs('paperMailStart_', {}, 'cron:paperMail', 'read');
    if (!start || start.off || start.already) return Object.assign(res, start && { off: start.off, already: start.already });
    for (const p of start.people) {
      let err = null;
      try {
        if (!papers.has(p.key)) {
          const w = await runGs('waPaperFor_', { userId: p.id }, 'paperMail', 'read', 40);
          let buf = null, b = null;
          if (w && w.ok && w.spec) {
            const { pdfInOwnProcess } = await import('./wa-pdf.mjs');
            const spec = await waPaperCars(w);
            const turn = waPdfChain.then(() => pdfInOwnProcess(spec));
            waPdfChain = turn.catch(() => {});
            buf = await turn; b = spec.b || [];
          }
          papers.set(p.key, { b64: buf && buf.toString('base64'), b, filename: w && w.filename });
        }
        const f = papers.get(p.key);
        if (!f.b64) { res.none++; continue; }   // no sales yesterday: nothing to print, asked again until noon
        const m = await runGs('paperMailMsg_', { userId: p.id, b: f.b }, 'paperMail', 'read');
        if (!m || !m.ok) throw new Error(m && m.error || 'no_message');
        const msg = Object.assign({}, m.msg, { attachments: [{ name: f.filename, mime: 'application/pdf', b64: f.b64 }] });
        if (MAIL_OFF) console.log('[mail off] newspaper');
        else {
          const r = await bridgeCall({ op: 'mail', msg }, 180000);
          if (r.attached !== 1) throw new Error('bridge_without_attachment');
        }
        res.sent++;
      } catch (e) { err = String(e && e.message || e).slice(0, 160); res.failed++; res.why = err; console.error(new Date().toISOString(), 'paper-mail', err); }
      await runGs('paperMailDone_', { userId: p.id, ok: !err, error: err }, 'paperMail', 'write').catch((e) => console.error('paper-mail note', e && e.message || e));
    }
    return res;
  } finally { paperMailBusy = false; }
}
const riyadhHour = () => new Date(Date.now() + 3 * 3600e3).getUTCHours();
// a file kept for Meta to fetch; back: its link
function waFileKeep(buf, ext) {
    for (const [k, v] of waFiles) if (Date.now() - v.at > 1800000) waFiles.delete(k);
    const id = randomBytes(16).toString('hex');
    waFiles.set(id, { buf, at: Date.now(), mime: ext === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    if (waFiles.size > 60) waFiles.delete(waFiles.keys().next().value);
    return envProps.WA_CARD_URL + '/f/' + id + '.' + ext;
}
async function waFileOut(f, buf, ext, t0) {
    const r = f.msg ? await runGs('waSendAnswerDoc_', { to: f.to, link: waFileKeep(buf, ext), filename: f.filename, msg: f.msg }, 'waAnswer', 'read')
      : await runGs('waSendDoc_', { to: f.to, link: waFileKeep(buf, ext), filename: f.filename, caption: f.caption }, 'waDoc', 'read');
    console.log(new Date().toISOString(), 'wa-file', ext, buf.length, (Date.now() - t0) + 'ms', r && r.ok ? 'sent' : 'refused ' + (r && (r.code || r.error) || ''));
}
const waCards = new Map();   // data -> {png, at}
async function waCard(data, sig) {
  const now = Date.now();
  for (const [k, v] of waCards) if (now - v.at > 900000) waCards.delete(k);
  if (waCards.has(data)) return waCards.get(data).png;
  const want = createHmac('sha256', envProps.WA_CARD_KEY).update(data).digest('hex').slice(0, 32);
  if (!secretOk(sig, want)) return null;
  let o = null;
  try {
    let raw = Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    // the full report page comes gzipped (its figures run to a few kilobytes)
    if (raw[0] === 0x1f && raw[1] === 0x8b) raw = zlib.gunzipSync(raw, { maxOutputLength: 200000 });
    o = JSON.parse(raw.toString('utf8'));
  } catch (e) { return null; }
  if (!o || !o.s || !(now - Number(o.t) < 864e5)) return null;
  waCardMod = waCardMod || await import('./wa-card.mjs');
  const png = Buffer.from(waCardMod.cardPng(o.s));
  if (waCards.size > 200) waCards.delete(waCards.keys().next().value);
  waCards.set(data, { png, at: now });
  return png;
}

const server = http.createServer(async (req, res) => {
  const t0 = Date.now();
  if (retiring) res.setHeader('Connection', 'close');   // the next request goes to the new server
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, corsHeaders(req)); return res.end(); }
    if (req.method === 'GET' && url.pathname === '/health') return send(req, res, 200, JSON.stringify({ ok: true, gs: bundle.GS_HASH, up: BOOT }));
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/exec')) {
      // every open phone pings every few minutes: that writes nothing and must not wait for a save; only ?jobs=1 runs jobs
      const jobs = url.searchParams.get('jobs') === '1';
      const r = await runGs('doGet', { parameter: Object.fromEntries(url.searchParams) }, jobs ? 'doGet' : 'ping', jobs ? 'write' : 'read');
      return send(req, res, 200, contentOf(r));
    }
    // the nightly backup (bridge/Bridge.gs pulls it): one table per call, read from Postgres itself
    if (req.method === 'POST' && url.pathname === '/backup') {
      const b = JSON.parse(await readBody(req) || '{}');
      if (!secretOk(b.secret, BRIDGE.secret)) return send(req, res, 403, '{"ok":false,"error":"forbidden"}');
      return send(req, res, 200, JSON.stringify(await backupPart(b.table)));
    }
    if (req.method === 'POST' && url.pathname.startsWith('/cron/')) {
      const b = JSON.parse(await readBody(req) || '{}');
      if (!secretOk(b.secret, env.CRON_SECRET)) return send(req, res, 403, '{"ok":false,"error":"forbidden"}');
      const job = JOBS[url.pathname.slice(6)];
      if (!job) return send(req, res, 404, '{"ok":false,"error":"not_found"}');
      await job();
      return send(req, res, 200, '{"ok":true}');
    }
    // WhatsApp Cloud API webhook (WhatsApp.gs): GET is Meta's one-time check, POST the signed messages.
    // Only this route sets parameter.wa, so /exec can never reach the webhook; the .gs code checks the HMAC.
    const cardM = req.method === 'GET' && /^\/wa-card\/([A-Za-z0-9_-]{20,8000})\.([0-9a-f]{32})\.png$/.exec(url.pathname);
    const vidM = req.method === 'GET' && /^\/wa-card\/v\/([0-9a-f]{32})\.mp4$/.exec(url.pathname);
    const fileM = req.method === 'GET' && /^\/wa-card\/f\/([0-9a-f]{32})\.(xlsx|pdf)$/.exec(url.pathname);
    if (fileM) {
      const v = waFiles.get(fileM[1]);
      console.log(new Date().toISOString(), 'wa-file', v ? 'served ' + v.buf.length : 'not found');
      if (!v) return send(req, res, 404, '{"ok":false}');
      res.writeHead(200, { 'Content-Type': v.mime, 'Content-Length': v.buf.length, 'Cache-Control': 'private, max-age=1800', 'X-Content-Type-Options': 'nosniff' });
      return res.end(v.buf);
    }
    if (vidM) {
      const v = waVideos.get(vidM[1]);
      console.log(new Date().toISOString(), 'wa-video', v ? 'served ' + v.buf.length : 'not found', String(req.headers['user-agent'] || '').slice(0, 60));
      if (!v) return send(req, res, 404, '{"ok":false}');
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': v.buf.length, 'Cache-Control': 'private, max-age=1800', 'X-Content-Type-Options': 'nosniff' });
      return res.end(v.buf);
    }
    if (cardM) {
      const png = await waCard(cardM[1], cardM[2]);
      console.log(new Date().toISOString(), 'wa-card', png ? 'served ' + png.length : 'not found', String(req.headers['user-agent'] || '').slice(0, 60));
      if (!png) return send(req, res, 404, '{"ok":false}');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'private, max-age=900', 'X-Content-Type-Options': 'nosniff' });
      return res.end(png);
    }
    if (url.pathname === '/whatsapp') {
      if (req.method === 'GET') {
        const r = await runGs('doGet', { parameter: Object.fromEntries(url.searchParams) }, 'waVerify', 'write');
        return send(req, res, 200, contentOf(r), { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      if (req.method === 'POST') {
        const text = await readBody(req);
        const sig = String(req.headers['x-hub-signature-256'] || '');
        // Meta reports a message it could not deliver only in a later status call: log its error code and title
        // (no number, no text), so a refused reply is visible
        try {
          for (const en of JSON.parse(text).entry || []) for (const ch of en.changes || []) for (const st of (ch.value && ch.value.statuses) || [])
            if (st.status === 'failed') console.error(new Date().toISOString(), 'whatsapp delivery failed', (st.errors || []).map((x) => x.code + ' ' + (x.title || '') + ' ' + ((x.error_data && x.error_data.details) || '')).join('; ').slice(0, 300));
        } catch (eS) { /* not JSON: the .gs code ignores it too */ }
        // Meta retries anything but a 200 for days: the answer is always 200, the work is in the .gs code.
        // A call that carries only delivery statuses (sent, delivered, read: three for every message we send) has
        // nothing for the .gs code, which ignores it; running it anyway took the company-wide write lock three
        // times per reply and timed out behind a report being built (2026-12-16)
        let hasMsg = true;
        try { hasMsg = (JSON.parse(text).entry || []).some((en) => (en.changes || []).some((ch) => ch.value && Array.isArray(ch.value.messages) && ch.value.messages.length)); } catch (eM) { hasMsg = true; }
        waCountLater(text, sig);
        if (!hasMsg) return send(req, res, 200, '{"ok":true}');
        // Answer Meta at once, then do the work (2026-12-16 outage): a call that waited on a slow report or a
        // database timeout (121 s) made Meta give up and hold back later messages for hours. The answer to the
        // person goes out through the Graph API either way.
        send(req, res, 200, '{"ok":true}');
        waWork(text, sig, t0);
        return;
      }
    }
    if (req.method === 'POST' && (url.pathname === '/' || url.pathname === '/exec')) {
      const text = await readBody(req);
      let action = null, preview = false; try { const p = JSON.parse(text); action = p && typeof p.action === 'string' ? p.action : null; preview = PREVIEWS.has(action) && p.dryRun === true; } catch (e) { /* doPost answers bad_request */ }
      if (action === 'newspaperPdf') return send(req, res, 200, JSON.stringify(await newspaperPdf(text)));
      const r = await runGs('doPost', { postData: { contents: text, type: 'text/plain' }, parameter: {} }, preview ? action + ':preview' : action, preview || isRead(action) ? 'read' : 'write');
      if (env.LOG_REQUESTS) console.log(new Date().toISOString(), action, (Date.now() - t0) + 'ms');
      // a free question to the assistant inside the app: the rights were checked above, the model is asked here
      if (action === 'getAssistant') return send(req, res, 200, await appAssistant(contentOf(r)));
      return send(req, res, 200, contentOf(r));
    }
    send(req, res, 404, '{"ok":false,"error":"not_found"}');
  } catch (err) {
    console.error(new Date().toISOString(), req.method, url.pathname, err && err.stack || err);
    // the client reads errors in the body, as from Apps Script
    send(req, res, 200, JSON.stringify({ ok: false, error: err && err.message === 'too_large' ? 'too_large' : 'server_error' }));
  }
});

// ---------- backup ----------
// {tables:[...]} without a table; {table, rows:[[id, data, updatedAt]...], count, sha256} with one
async function backupPart(table) {
  if (!table) return { ok: true, tables: SHEET_NAMES.slice(), settings: true, at: new Date().toISOString() };
  if (table === '__settings') {
    const rows = await sql.unsafe('select key, value from app.settings order by key');
    return { ok: true, table, rows: rows.map((r) => [r.key, r.value]) };
  }
  if (!TABLE[table]) return { ok: false, error: 'not_found' };
  const conn = await sql.reserve();
  try {
    await conn.unsafe(COMMON.beginRead); await conn.unsafe(COMMON.role);
    const rows = await conn.unsafe(TABLE[table].loadAll);
    await conn.unsafe(COMMON.commit);
    const out = rows.map((r) => [r.id, r.raw, r.updated_text]);
    const h = createHash('sha256'); for (const r of out) h.update(r[0] + '|' + r[1] + '\n');
    return { ok: true, table, rows: out, count: out.length, sha256: h.digest('hex') };
  } catch (e) { try { await conn.unsafe(COMMON.rollback); } catch (e2) { /* gone */ } throw e; }
  finally { conn.release(); }
}

// ---------- the weather of the purchasing plan ----------
// Asked in read mode, fetched here with no lock held, stored in one short write. Only the coordinates of a city go out.
// It runs every hour and asks for nothing younger than six hours; what does not arrive leaves the plan as it was.
async function planWeather() {
  const ask = await runGs('planWeatherAsk_', {}, 'planWeatherAsk', 'read');
  if (ask.off || !ask.list || !ask.list.length) return ask.off ? { off: true } : { fresh: true };
  const get = async (url) => {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'daily-purchasing-plan/1.0' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) return null;
      const t = await r.text(); return t.length > 2e6 ? null : JSON.parse(t);
    } catch (e) { return null; }
  };
  const answers = [];
  for (const x of ask.list) { const [past, next] = await Promise.all([get(x.past), get(x.next)]); answers.push({ id: x.id, city: x.city, past, next }); }
  const read = await runGs('planWeatherRead_', answers, 'planWeatherRead', 'read');
  return read.all ? runGs('planWeatherKeep_', read, 'planWeatherKeep', 'write') : read;
}

// ---------- the schedule (was Apps Script time triggers) ----------
// Riyadh is UTC+3 all year. Each job's own once-only flags stop a double send.
const JOBS = {
  missingEntries: () => runGs('missingEntriesDaily_', {}, 'cron:missingEntries', 'write'),
  purchasesDigest: () => runGs('purchasesDigestDaily_', {}, 'cron:purchasesDigest', 'write'),
  staleHandoffs: () => runGs('checkStaleHandoffs_', {}, 'cron:staleHandoffs', 'write'),
  waReport: () => runGs('waDailyReportsDaily_', {}, 'cron:waReport', 'write'),
  waRemind: () => runGs('waRemindersDaily_', {}, 'cron:waRemind', 'write'),
  depConfirm: () => runGs('depositConfirmDaily_', {}, 'cron:depConfirm', 'write'),
  collectorsHold: () => runGs('collectorsHoldDaily_', {}, 'cron:collectorsHold', 'write'),
  waAlert: () => runGs('waAlertsDaily_', {}, 'cron:waAlert', 'write'),
  waPaper: () => waPaperMorning(),
  planWeather: () => planWeather(),
  paperMail: () => paperMailMorning(),
  hourly: () => runGs('doGet', { parameter: {} }, 'doGet', 'write')
};
const SCHEDULE = [   // [Riyadh hour, minute, job]
  [7, 0, 'missingEntries'], [23, 0, 'purchasesDigest'], [6, 0, 'staleHandoffs'],
  [8, 0, 'waRemind'], [21, 0, 'waReport'], [8, 0, 'depConfirm'], [15, 0, 'collectorsHold'], [9, 0, 'waAlert'], [9, 0, 'waPaper']   // WhatsApp; each does nothing until switched on in Admin
];
let lastTick = '';
function tick() {
  if (env.CRON_OFF === '1' || !inCharge) return;
  const now = new Date(Date.now() + 3 * 3600e3);   // Riyadh wall clock
  const key = now.toISOString().slice(0, 16);
  if (key === lastTick) return; lastTick = key;
  const h = now.getUTCHours(), m = now.getUTCMinutes();
  const due = SCHEDULE.filter(([H, M]) => H === h && M === m).map((x) => x[2]);
  if (m === 5) due.push('hourly');
  if (m === 20) due.push('planWeather');
  if (h >= 8 && h < 12 && m % 15 === 0) due.push('paperMail');
  // the WhatsApp runs answer {sent, skipped, failed, off, already}: counts only, no names or numbers
  for (const j of due) JOBS[j]().then((r) => console.log('job ' + j + ' done' + (/^(wa|paper|planWeather)/.test(j) && r ? ' ' + JSON.stringify(r).slice(0, 200) : ''))).catch((e) => console.error('job ' + j + ' failed', e));
}
setInterval(tick, 20000);

server.keepAliveTimeout = 130000;   // longer than Caddy keeps an idle connection (2 min): Caddy closes it, never this side under a request
// only this machine: Caddy (VM) or Tailscale Funnel (office PC) brings the outside in over HTTPS
const listen = () => new Promise((ok) => server.listen(PORT, env.HOST || '127.0.0.1', () => {
  console.log('bestgas api on :' + PORT + ' (gs ' + bundle.GS_HASH + ')' + (MAIL_OFF ? ' MAIL OFF' : '') + (env.CRON_OFF === '1' ? ' CRON OFF' : ''));
  ok();
}));
// warm: load every table once, so the first person waits for nothing
const warmUp = () => runGs('doGet', { parameter: {} }, 'doGet', 'write').then(() => console.log('warm'));
if (STANDBY) {
  // beside a server that is answering: everything is loaded and worked out first, then this one takes over.
  // A failure leaves the other in charge.
  warmUp().then(() => warmScreens(true)).then(listen).then(() => process.send({ t: 'ready' }))
    .catch((e) => { console.error('warm-up failed', e); process.exit(1); });
} else {
  listen().then(warmUp)
    .then(() => runGs('waStatus_', null, 'waStatus', 'read').then((s) => console.log('waStatus ' + JSON.stringify(s)), (e) => console.error('waStatus failed', e && e.message)))
    .then(() => warmScreens()).catch((e) => console.error('warm-up failed', e))
    .then(() => { if (env.PAPER_MAIL_NOW === '1' || (env.CRON_OFF !== '1' && riyadhHour() >= 8 && riyadhHour() < 20)) return paperMailMorning().then((r) => console.log('job paperMail done ' + JSON.stringify(r))); }).catch((e) => console.error('job paperMail failed', e));
}

// After a restart the first people waited 3-12 s while every report ran cold (2026-12-03). The server now
// opens the main screens once itself, as the first active admin, with a token it signs and never sends out.
// Reads only; any failure is ignored. WARM_SCREENS=0 turns it off.
async function warmScreens(strict) {
  if (env.WARM_SCREENS === '0') return;
  const t0 = Date.now();
  const [u] = await sql.unsafe("select id, data->>'tokenEpoch' ep from app.users where data->>'role' = 'admin' and coalesce(data->>'active', 'true') <> 'false' order by seq limit 1");
  if (!u) return;
  const conn = await sql.reserve();
  let token;
  try {
    const out = await core.runAsync(core.runRequest(eng, { action: 'warm', mode: 'read', invoke() { return bundle.createGs(eng.G).issueToken_(u.id, Number(u.ep) || 0); } }), ioFor(conn));
    token = out.result;
  } finally { conn.release(); }
  if (!token) return;
  for (const action of ['bootstrap', 'getDashboardAll', 'myPendingActions', 'missingEntryBranches', 'getInventoryLive', 'getHeldCashTrend',
    'getDashboardComparison', 'getSalesReport', 'listHandoffs', 'listEntries', 'collectionsData']) {
    const open = () => runGs('doPost', { postData: { contents: JSON.stringify({ action, token }), type: 'text/plain' }, parameter: {} }, action, 'read');
    await open().catch(() => strict ? open() : null);   // beside a working server: twice failed is not ready
  }
  console.log('screens warm in ' + (Date.now() - t0) + 'ms');
}
// a restart lets the saves and the WhatsApp answers already running finish first, 25 seconds at most (2026-12-28)
let leaving = false;
function leave(ms, gently) {
  if (leaving) { if (!gently) { server.closeIdleConnections(); setTimeout(() => process.exit(0), ms); } return; } leaving = true;
  // gently: only the door shuts. An idle connection stays until it is used once more (and told to close) or runs out:
  // closing it here could cut a request that was just being sent on it
  const closed = new Promise((ok) => (gently ? net.Server.prototype.close : server.close).call(server, ok));
  const quiet = async () => { await closed; await Promise.all([waPdfChain, waAiChain, waVideoChain]); while (paperMailBusy && !paperElsewhere) await new Promise((ok) => setTimeout(ok, 500)); await waCountFlush(); };
  Promise.race([quiet().catch(() => {}), new Promise((ok) => setTimeout(ok, ms))])
    .finally(() => sql.end({ timeout: 5 }).finally(() => process.exit(0)));
}
if (!UNDER) for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => leave(25000));
else {
  // systemd signals every process of the service: main.mjs decides, and says so
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => leave(25000));
  process.on('SIGHUP', () => {});
  process.on('disconnect', () => { if (!leaving) leave(25000); });
  process.on('message', (m) => {
    if (!m) return;
    if (m.t === 'stop') leave(25000);
    if (m.t === 'retire') {
      tick(); inCharge = false; retiring = true;       // this minute's jobs are done here, the next ones there
      process.send({ t: 'retired', tick: lastTick, paper: paperMailBusy });
      setTimeout(() => leave(280000, true), 3000);           // what is running finishes; kept connections are closed as they answer
    }
    if (m.t === 'go') { lastTick = m.tick || ''; if (m.paper) { paperMailBusy = true; paperElsewhere = true; } inCharge = true; tick(); console.log('in charge'); }
    if (m.t === 'alone' && paperElsewhere) { paperMailBusy = false; paperElsewhere = false; }
  });
}
