// ---------- WhatsApp: alerts to collectors, and a chatbot for every user (2026-12-06, the owner) ----------
// The owner, with a new WhatsApp Business number: "enable the text message to the collector also create
// chatbot so every user can chat with it directly any information he need about his data only he can get
// it directly". Meta's WhatsApp Cloud API, called directly (no partner in between).
//
// Nothing here runs until an admin fills Admin › Settings › WhatsApp (script properties, never returned by
// any action): WA_TOKEN, WA_PHONE_ID (already used by waNotifyCollector_ in Collection.gs), WA_APP_SECRET
// (signs Meta's webhook calls), WA_NOTICE_TEMPLATE (an approved utility template, three body variables:
// {{1}} first name, {{2}} what happened, {{3}} the link), WA_NOTICE_ROLES (who gets alerts on WhatsApp,
// default collectors), WA_BOT ('off' switches the chatbot off). WA_VERIFY_TOKEN is made here once and shown
// to the admin to paste into Meta's webhook form.
//
// Part 1, alerts: nmSend_ (Notify.gs), the one sender of every alert, calls waNotice_. A person whose role
// is in WA_NOTICE_ROLES and who has a phone gets the alert's subject as the template, with the same ?open=
// link as the email and the push. The collector's "request waiting for you" keeps its own richer template
// (waNotifyCollector_) and is skipped here.
//
// Part 2, the chatbot: Meta posts every message the business number receives to the webhook. The live
// server (server/server.mjs on branch supabase-backend) routes POST /whatsapp to doPost with
// parameter.wa = '1' and Meta's X-Hub-Signature-256 header; GET /whatsapp (Meta's one-time check) reaches
// doGet with the hub.* parameters. A message is answered only when:
//   - the signature is Meta's (HMAC-SHA256 of the raw body with WA_APP_SECRET, compared in constant time);
//   - the sender's number is the phone of exactly ONE active user (unknown numbers get nothing at all, and a
//     number on two accounts answers nobody: an admin's typo must never hand one person another's figures);
// and the answer is built by the app's own scoped actions called with THAT user (actionMyPendingActions_,
// actionDashboard_, actionSalesReport_): nothing here decides what a person may see.

var WA_GRAPH_ = 'https://graph.facebook.com/v21.0/';
var WA_NOTICE_DEFAULT_ = 'bgc_notice';
var WA_REPORT_DEFAULT_ = 'bgc_daily_report', WA_REMIND_DEFAULT_ = 'bgc_reminder';
var WA_RATE_N_ = 20, WA_RATE_SEC_ = 600;      // messages a person may send the bot in ten minutes
var WA_NOTICE_DEDUPE_SEC_ = 600;              // the same alert to the same person once in ten minutes

function waProps_() {
  var p = scriptProps_();
  return {
    token: p.WA_TOKEN || '', phoneId: p.WA_PHONE_ID || '', lang: p.WA_LANG || 'ar',
    appSecret: p.WA_APP_SECRET || '', notice: p.WA_NOTICE_TEMPLATE || '',
    roles: String(p.WA_NOTICE_ROLES || 'collector').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
    bot: p.WA_BOT !== 'off', verify: p.WA_VERIFY_TOKEN || '',
    // 2026-12-07: daily report, morning reminder, pairing (each off until the admin turns it on)
    report: p.WA_REPORT === 'on', reportTpl: p.WA_REPORT_TEMPLATE || WA_REPORT_DEFAULT_,
    remind: p.WA_REMIND === 'on', remindTpl: p.WA_REMIND_TEMPLATE || WA_REMIND_DEFAULT_,
    reportRoles: String(p.WA_REPORT_ROLES || '*').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
    pairing: p.WA_PAIRING === 'on',
    // 2026-12-08: the assistant (free questions answered by Claude), off until the admin turns it on and types a key
    ai: p.WA_AI === 'on', aiKey: p.WA_AI_KEY || '',
    // 2026-12-08: voice notes, transcribed by OpenAI on the server before the assistant answers
    sttKey: p.WA_STT_KEY || ''
  };
}
function waCanSend_(c) { c = c || waProps_(); return !!(c.token && c.phoneId); }
// the token Meta's webhook form asks for, made once
function waVerifyToken_() {
  var v = scriptProps_().WA_VERIFY_TOKEN;
  if (!v) { v = 'bgc-' + Utilities.getUuid().replace(/-/g, '').slice(0, 24); setScriptProp_('WA_VERIFY_TOKEN', v); }
  return v;
}

// Arabic and Urdu read right to left. WhatsApp sets each line's direction from its first letter, so a line
// that opens with a figure, an emoji, a * or a Latin name was drawn left to right inside an Arabic message.
// A right-to-left mark (U+200F) at the start of every line of a text that holds Arabic script fixes that;
// the text is cut again to its limit, since each mark is one more character.
var WA_RLM_ = '\u200F';
// The chat layout (2026-12-28, the owner: "the best design, as a CRM WhatsApp"): each answer reads as one card.
//   title in bold, one quiet detail line (day, place, currency), the key totals in bold quote blocks,
//   plain "label: figure" rows, WhatsApp's own lists ("- " and "1. "), one icon a section and no drawn lines.
// WhatsApp sets the font itself; bold, quotes, lists and space are what a message can choose. Applied once, here.
var WA_RULE_ = /^\s*━{6,}\s*$/;
var WA_STEP_ = /^\*?\s*(أولاً|ثانياً|ثالثاً|رابعاً|خامساً|Step \d+|پہلا[^:：]*|دوسرا[^:：]*|تیسرا[^:：]*|مرحلہ[^:：]*)\s*[:：]/i;
var WA_KEY_ = /إجمالي|صافي|المتبقي|total|net|remaining|کل |خالص|باقی/i;
function waStyle_(s) {
  if (typeof s !== 'string' || s.indexOf('\n') < 0) return s;
  // an English message carries a left-to-right mark on each line (Arabic names inside it): taken off for the
  // layout and put back on every line after it
  var ltr = /^\u200F?\u200E/m.test(s);
  var L = s.split('\n').map(function (x) { return x.replace(/^[\u200F\u200E]+/, '').replace(/\s+$/, ''); }), out = [], m;
  var plain = function (t) { return String(t).replace(/[*_]/g, '').trim(); };
  var last = function () { return out.length ? out[out.length - 1] : ''; };
  var gap = function () { if (out.length && last() !== '') out.push(''); };
  // "📊 Sales" -> 📊 *Sales*: the icon stays outside the bold
  var head = function (t) { var h = /^([^\s\w\u0600-\u06FF(]+)\s+(.+)$/.exec(plain(t)); return h ? h[1] + ' *' + h[2] + '*' : '*' + plain(t) + '*'; };
  var first = 0; while (first < L.length && !L[first].trim()) first++;
  for (var i = 0; i < L.length; i++) {
    var l = L[i], t = l.trim(), nx = (L[i + 1] || '').trim();
    if (!t) { gap(); continue; }
    if (WA_RULE_.test(l)) { gap(); continue; }
    // the steps of the cash equation ("Step 1: Sales"): the rows under them say it already
    if (WA_STEP_.test(t) && t.charAt(0) === '*') { gap(); continue; }
    // a report's title: its day and place go to the quiet line under it, in one with the currency
    if ((m = /^\*(.+?)\s+(\d{4})-(\d\d)-(\d\d)(?:\s*\(([^)]+)\))?\*$/.exec(t))) {
      gap(); out.push(head(m[1].replace(/\s+(ليوم|لیوم|for|of)$/i, '')));
      var sub = [m[4] + '/' + m[3] + '/' + m[2]]; if (m[5]) sub.push(m[5]);
      if (/^_[^_]+_$/.test(nx)) { sub.push(plain(nx)); i++; }
      out.push('_' + sub.join(' · ') + '_'); gap(); continue;
    }
    // the same for a period in brackets: "Sales this month (01/12/2026 – 27/12/2026) (all branches)"
    if (i === first && (m = /^\*([^*(]+?)\s*\((\d\d\/[^)]*)\)(?:\s*\(([^)]+)\))?\*$/.exec(t))) {
      out.push(head(m[1])); var sb = [m[2]]; if (m[3]) sb.push(m[3]);
      if (/^_[^_]+_$/.test(nx)) { sb.push(plain(nx)); i++; }
      out.push('_' + sb.join(' · ') + '_'); gap(); continue;
    }
    if (i === first && (m = /^(\*[^*]+\*)\s+·\s+(.+)$/.exec(t))) { out.push(head(m[1])); out.push('_' + plain(m[2]) + '_'); gap(); continue; }
    // a comparison: the name, then now, before and the change on two short lines
    if (/^[^\s▫•]\S*\s+\*[^*]+\*$/.test(t) && !/^▫/.test(t) && (m = /^\s{4,}[^*:：]+[:：]\s+\*([^*]+)\*$/.exec(L[i + 1] || ''))) {
      var was = /^\s{4,}([^*:：]+)[:：]\s+(.+)$/.exec(L[i + 2] || ''), ch = /^\s{4,}(\S.*)$/.exec(L[i + 3] || '');
      if (was && ch) {
        gap(); out.push(head(t)); out.push('> *' + m[1].trim() + '*' + (/\d/.test(ch[1]) ? '   ' + ch[1].trim() : ''));
        out.push('> _' + was[1].trim() + ': ' + plain(was[2]) + '_'); i += 3; continue;
      }
    }
    // a result on two lines, its name then its figure: a key total
    if (/^\S+\s+\*[^*]+\*$/.test(t) && (m = /^\s{4,}\*([^*]*\d[^*]*)\*(.*)$/.exec(L[i + 1] || ''))) {
      gap(); out.push('> ' + head(t)); out.push('> *' + m[1].trim() + '*' + m[2]); i++;
      if (/^\s{4,}_/.test(L[i + 1] || '')) { out.push('> ' + L[i + 1].trim()); i++; }
      gap(); continue;
    }
    // the link at the end
    if (/https?:\/\//.test(t) && i >= L.length - 3 && !/^[>*_]/.test(t)) {
      var u = /(https?:\/\/\S+)/.exec(t)[1], pre = plain(t.replace(u, ''));
      gap(); if (pre) out.push('_' + pre + '_'); out.push(u); continue;
    }
    // "*Total: 190 units*"
    if ((m = /^(\S*\s*)\*([^*:：]+)[:：]\s+([^*]*\d[^*]*)\*(.*)$/.exec(t)) && !/^(▫|\d+\.)/.test(t)) { gap(); out.push('> ' + m[1] + '*' + m[2].trim() + ': ' + m[3].trim() + '*' + m[4]); gap(); continue; }
    // rows of a list: WhatsApp's own bullets
    if ((m = /^[▫•]\uFE0F?\s*(.+)$/.exec(t))) {
      // a month's name, its figures under it: a small heading
      if (/^\*[^*]+\*/.test(m[1]) && /^\s{4,}\S/.test(L[i + 1] || '')) { gap(); out.push(m[1]); continue; }
      out.push('- ' + m[1].replace(/\s{2,}/g, ' ')); continue;
    }
    // "1. Olaya — 1,214.00": the figure in bold
    if ((m = /^(\d+)\.\s+(.+)$/.exec(t))) { out.push(m[1] + '. ' + m[2].replace(/\s+—\s+([\d,.]+)$/, ':  *$1*').replace(/\s{2,}/g, '  ')); continue; }
    // "💰 Sales:  *7,210.00*": a key total in a block, any other a plain row
    if ((m = /^([^\s\w\u0600-\u06FF*]+)\s+\*?([^*:：]+)[:：]\*?\s+(.+)$/.exec(t)) && !/^\s/.test(l) && t.indexOf(' · ') < 0) {
      if (WA_KEY_.test(m[2]) && /^\*?[\d-]/.test(m[3])) {
        gap(); out.push('> ' + m[1] + ' *' + m[2].trim() + '*'); out.push('> ' + (/^\*/.test(m[3]) ? m[3] : '*' + m[3] + '*'));
        if (/^_/.test(nx)) { out.push('> ' + nx); i++; }
        gap();
      } else out.push(m[1] + ' ' + m[2].trim() + ':  ' + (/^[\d,.]+$/.test(m[3]) ? '*' + m[3] + '*' : m[3]));
      continue;
    }
    // a heading on its own
    if (/^(\S+\s+)?\*[^*]+\*$/.test(t) && !/^\s/.test(l)) { gap(); out.push(head(t)); if (i === first && nx && !/^_/.test(nx)) gap(); continue; }
    // figures under a month's name lose their indent
    out.push(/^\s{4,}\S/.test(l) ? t.replace(/\s{2,}·\s{2,}/g, ' · ').replace(/:\s{2,}/g, ': ') : l);
  }
  var res = out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
  if (ltr) res = res.split('\n').map(function (x) { return waMark_(x, '\u200E'); }).join('\n');
  return res;
}
// the direction mark goes after "> ", "- " and "1. ", or WhatsApp no longer draws the quote or the list
function waMark_(l, mark) { var m = /^(> |- |\d+\. )/.exec(l); return m ? m[1] + mark + l.slice(m[1].length) : mark + l; }
function waRtl_(s, max) {
  if (typeof s !== 'string' || !/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(s)) return s;
  // a quote line keeps its "> " first, or WhatsApp no longer draws it as a quote: the mark goes after it
  var out = s.split('\n').map(function (l) { return !l || /^[\u200E\u200F]/.test(l.replace(/^(> |- |\d+\. )/, '')) ? l : waMark_(l, WA_RLM_); }).join('\n');
  return max && out.length > max ? out.slice(0, max - 1) + '\u2026' : out;
}
function waRtlPayload_(p) {
  var laid = p && p.laid; if (laid) delete p.laid;   // already laid out (waSendAnswer_): once only
  try {
    if (p.text && p.text.body) p.text.body = waRtl_(laid ? p.text.body : waStyle_(p.text.body), 4096);
    if (p.image && p.image.caption) p.image.caption = waRtl_(waStyle_(p.image.caption), 1024);
    var it = p.interactive;
    if (it) {
      if (it.body && it.body.text) it.body.text = waRtl_(laid ? it.body.text : waStyle_(it.body.text), 1024);
      if (it.footer && it.footer.text) it.footer.text = waRtl_(it.footer.text, 60);
      if (it.header && it.header.type === 'text' && it.header.text) it.header.text = waRtl_(it.header.text, 60);
    }
    var cs = p.template && p.template.components;
    if (cs) cs.forEach(function (c) { (c.parameters || []).forEach(function (x) { if (x.type === 'text' && x.text) x.text = waRtl_(x.text, 1024); }); });
  } catch (e) { /* never stop a message over its direction */ }
  return p;
}

// One POST to the Cloud API. Never throws: {ok, code, error}.
function waPost_(payload) {
  var c = waProps_();
  payload = waRtlPayload_(payload);
  if (!waCanSend_(c)) return { ok: false, error: 'not_configured' };
  var res;
  try {
    res = UrlFetchApp.fetch(WA_GRAPH_ + encodeURIComponent(c.phoneId) + '/messages', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + c.token }, payload: JSON.stringify(payload)
    });
  } catch (e) { return { ok: false, error: 'fetch_failed' }; }
  var code = res.getResponseCode(), err = null;
  if (code < 200 || code >= 300) {
    // Meta's own reason (no token in it) for the admin's test and the audit trail
    try { var j = JSON.parse(res.getContentText()); err = j && j.error ? String(j.error.message || j.error.code || '').slice(0, 160) : null; } catch (e2) { err = null; }
  }
  return { ok: code >= 200 && code < 300, code: code, error: err };
}
function waSendText_(to, text) {
  return waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), type: 'text',
    text: { preview_url: false, body: String(text).slice(0, 4000) } });
}
function waSendTemplate_(to, name, lang, params) {
  return waPost_({ messaging_product: 'whatsapp', to: String(to), type: 'template',
    template: { name: name, language: { code: lang || 'ar' },
      components: [{ type: 'body', parameters: params.map(function (v) { return { type: 'text', text: String(v == null || v === '' ? '-' : v).replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').slice(0, 900) }; }) }] } });
}
function waMask_(phone) { var s = String(phone || ''); return s.length > 4 ? s.slice(0, 3) + '…' + s.slice(-3) : '…'; }

// ---------- Part 1: the alert, as nmSend_ hands it over ----------
function waNotice_(u, o) {
  try {
    if (!u || !u.phone || u.active === false || !o || o.ev === 'collector_receive' || waOptedOut_(u.id)) return false;
    var c = waProps_();
    if (!waCanSend_(c) || c.roles.indexOf(u.role) < 0 && c.roles.indexOf('*') < 0) return false;
    var key = 'wan_' + u.id + '_' + String(o.link || o.subject || '').slice(-80);
    try { var cache = CacheService.getScriptCache(); if (cache.get(key)) return false; cache.put(key, '1', WA_NOTICE_DEDUPE_SEC_); } catch (eC) { /* no cache: send */ }
    var send = function () {
      var r = waSendTemplate_(u.phone, c.notice || WA_NOTICE_DEFAULT_, c.lang, [firstName_(u.name), o.subject, o.link || DEFAULT_APP_URL]);
      logAudit_(r.ok ? 'whatsapp_notice_sent' : 'whatsapp_notice_failed', 'system', u.id + (r.ok ? '' : ' ' + (r.code || '') + ' ' + (r.error || '')));
    };
    afterCashLock_(send);
    return true;
  } catch (e) { console.error('whatsapp notice: ' + e); return false; }
}

// ---------- Part 2: the webhook ----------
// GET: Meta's one-time check (hub.mode=subscribe, hub.verify_token, hub.challenge) answers the challenge.
function waVerifyGet_(p) {
  var want = scriptProps_().WA_VERIFY_TOKEN || '';
  if (p['hub.mode'] === 'subscribe' && want && waSafeEq_(String(p['hub.verify_token'] || ''), want)) {
    return ContentService.createTextOutput(String(p['hub.challenge'] || '').replace(/[^\w.-]/g, '').slice(0, 200));
  }
  return ContentService.createTextOutput('forbidden');
}
function waSafeEq_(a, b) {
  a = String(a); b = String(b);
  var diff = a.length ^ b.length;
  for (var i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function waHex_(bytes) { return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join(''); }
function waSignatureOk_(body, header, secret) {
  if (!secret || !header) return false;
  var m = /^sha256=([0-9a-f]{64})$/i.exec(String(header).trim());
  if (!m) return false;
  return waSafeEq_(waHex_(Utilities.computeHmacSha256Signature(body, secret)), m[1].toLowerCase());
}
function waHeader_(e, name) {
  var h = e && e.headers || {};
  for (var k in h) if (Object.prototype.hasOwnProperty.call(h, k) && String(k).toLowerCase() === name) return String(h[k]);
  return '';
}

// POST: always {ok:true} (Meta retries anything else for days); the work is in what it does.
function waWebhook_(e) {
  var out = { ok: true, handled: 0 };
  try {
    var body = e && e.postData ? String(e.postData.contents || '') : '';
    var c = waProps_();
    if (!waSignatureOk_(body, waHeader_(e, 'x-hub-signature-256'), c.appSecret)) {
      try { logAudit_('whatsapp_bad_signature', 'system', c.appSecret ? 'mismatch' : 'no app secret set'); } catch (eA) {}
      return json_({ ok: true, ignored: 'signature' });
    }
    var j = JSON.parse(body);
    if (!j || j.object !== 'whatsapp_business_account' || !Array.isArray(j.entry)) return json_({ ok: true, ignored: 'object' });
    j.entry.forEach(function (en) {
      (en && Array.isArray(en.changes) ? en.changes : []).forEach(function (ch) {
        var v = ch && ch.value;
        // a message Meta took and then could not deliver (131047: outside the 24 hours; 131042: payment) says so here
        if (v && Array.isArray(v.statuses)) v.statuses.forEach(function (s) {
          if (s && s.status === 'failed') console.log('whatsapp not delivered ' + waMask_(s.recipient_id) + ' ' + ((s.errors || []).map(function (x) { return x.code + ' ' + String(x.title || '').slice(0, 80); }).join('; ')));
        });
        // a message to another number on the same Meta account is not ours
        if (!v || !Array.isArray(v.messages) || (c.phoneId && v.metadata && v.metadata.phone_number_id && String(v.metadata.phone_number_id) !== String(c.phoneId))) return;
        v.messages.forEach(function (m) { if (waHandleMessage_(m, c)) out.handled++; });
      });
    });
  } catch (err) {
    try { logAudit_('whatsapp_webhook_error', 'system', String(err && err.message || err).slice(0, 300)); } catch (e2) {}
  }
  if (WA_AI_JOBS_ && WA_AI_JOBS_.length) out.ai = WA_AI_JOBS_;
  if (WA_VID_JOBS_ && WA_VID_JOBS_.length) out.vid = WA_VID_JOBS_;
  if (WA_PAGE_JOBS_ && WA_PAGE_JOBS_.length) out.pages = WA_PAGE_JOBS_;
  if (WA_SLIP_JOBS_ && WA_SLIP_JOBS_.length) out.slip = WA_SLIP_JOBS_;
  return json_(out);
}

// the ONE active user whose phone is this number, or null (none, or more than one)
function waUserByPhone_(from) {
  var n = waNumber_(from);
  if (!n) return null;
  var hits = readSheet(SHEETS.USERS).filter(function (u) { return u && u.active !== false && u.phone && waNumber_(u.phone) === n; });
  if (hits.length > 1) { logAudit_('whatsapp_shared_number', 'system', waMask_(n) + ' on ' + hits.length + ' accounts'); return null; }
  return hits[0] || null;
}

function waHandleMessage_(m, c) {
  if (!m || !m.from || !m.id) return false;
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (eC) { cache = null; }
  // Meta delivers a message again when an answer is slow: once only
  var seenKey = 'wam_' + String(m.id).replace(/[^\w.-]/g, '').slice(-80);
  if (cache) { if (cache.get(seenKey)) return false; cache.put(seenKey, '1', 21600); }
  var user = waUserByPhone_(m.from);
  if (!user) { logAudit_('whatsapp_unknown_number', 'system', waMask_(m.from)); return false; }
  if (!c.bot) return false;
  var text = m.type === 'text' && m.text ? m.text.body
    : m.type === 'interactive' && m.interactive ? ((m.interactive.button_reply || m.interactive.list_reply || {}).id || '')
    : m.type === 'button' && m.button ? (m.button.payload || m.button.text || '') : '';
  // only the people the admin chose (2026-12-28): the others get no answer at all, since an answer is what Meta counts.
  // Their STOP and START still work, silently.
  if (!waBotAllowed_(user.id)) {
    var op = waOptChange_(user, text, c); if (op) waSetOptOut_(user.id, waIntent_(text) === 'stop');
    var bk = 'wabl_' + user.id; if (!cache || !cache.get(bk)) { if (cache) cache.put(bk, '1', 21600); logAudit_('whatsapp_not_chosen', user.id, op ? 'choice kept' : null); }
    return false;
  }
  if (cache) {
    var rk = 'war_' + user.id, n = Number(cache.get(rk) || 0) + 1;
    cache.put(rk, String(n), WA_RATE_SEC_);
    // STOP and START are heard past the limit (2026-12-23): a lost STOP left the person getting reports. Only one
    // that changes something passes, so repeating it is no way round the limit.
    if (n > WA_RATE_N_ && !waOptChange_(user, text, c)) { if (n === WA_RATE_N_ + 1) waSendText_(m.from, waT_(userLang_(user)).slow); return false; }
  }
  var intent = waIntent_(text), reply, card = {}, offNote = '';
  // the reply speaks the language the person wrote in (the owner, 2026-12-08); a bare digit keeps the
  // language of their account, a tapped button the language it was sent in (its id: i:<intent>:<lang>).
  // `who` is a copy used only to word the answer.
  var lang = m.type === 'text' ? waMsgLang_(text, user) : userLang_(user);
  var tap = /^i:([a-z]+):(ar|en|ur)$/.exec(String(text || ''));
  if (tap) { intent = WA_MENU_ALL_.indexOf(tap[1]) >= 0 || tap[1] === 'help' ? tap[1] : 'help'; lang = tap[2]; }
  var xact = /^x:(yes|no):(ar|en|ur)$/.exec(String(text || ''));
  // a group button of the menu (the owner, 2026-12-15: the grouped list read badly): g:<group>:<lang>
  var grp = /^g:([0-2]):(ar|en|ur)$/.exec(String(text || ''));
  if (grp) lang = grp[2];
  if (xact) lang = xact[2];
  // the place picker's rows: c:<intent>:<lang>:<city> opens that city's branches, p:<intent>:<lang>:<place>
  // answers for the place (all, #city:<name> or #loc:<id>)
  var pick = /^([cp]):([a-z]+):(ar|en|ur):([\s\S]{1,180})$/.exec(String(text || ''));
  if (pick && WA_PICK_INTENTS_.indexOf(pick[2]) < 0) pick = null;
  if (pick) { lang = pick[3]; intent = pick[2]; }
  // the PDF button of an answer: d:<intent>:<lang>:<what was asked>, the same report again as a file
  var dl = /^d:([a-z]+):(ar|en|ur):([\s\S]{0,200})$/.exec(String(text || '')), asked = null;
  if (dl && WA_MENU_ALL_.indexOf(dl[1]) < 0) dl = null;
  if (dl) lang = dl[2];
  var pickFor = '', pickCities = null;
  var who = waAsLang_(user, lang);
  if (c.pairing && !waIsPaired_(user)) {
    // pairing on: the number is trusted only after its owner sends the code the app shows them
    var code = String(text || '').replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); }).replace(/\D/g, '');
    if (code.length === 6 && waPairTry_(user, code, m.from)) { intent = 'paired'; reply = waT_(lang).paired + '\n\n' + waAnswer_(who, 'help'); }
    else { intent = 'unpaired'; reply = waT_(lang).needPair; }
  } else if (intent === 'stop' || intent === 'start') {
    waSetOptOut_(user.id, intent === 'stop');
    reply = waT_(lang)[intent === 'stop' ? 'stopped' : 'started'];
  } else if (dl) {
    // nothing is said while it is drawn: the file is the one message. A second tap within a minute asks for nothing.
    intent = 'pdf';
    var dk = 'wapdf_' + user.id + '_' + dl[1] + dl[2] + encodeURIComponent(dl[3]).slice(-160);
    if (cache && cache.get(dk)) return false;
    if (cache) cache.put(dk, '1', 60);
    reply = waAnswer_(who, dl[1], card, dl[3]);
    if (card.page) { waPdfQueue_(m.from, lang, dl[1], card.page, card.news, who.id, card.d); logAudit_('whatsapp_bot', user.id, 'pdf ' + dl[1] + ' ' + lang); return true; }
  } else if (grp) {
    intent = 'group';
    reply = waGroupText_(who, lang, Number(grp[1]));
  } else if (xact) {
    intent = 'action';
    reply = waActDo_(user, xact[1] === 'yes', lang);
  } else if (pick && pick[1] === 'c') {
    pickFor = intent; intent = 'pick';
    pickCities = String(pick[4]);
    reply = waPickText_(who, lang, pickFor, pickCities);
  } else if (pick) {
    if (intent === 'cash' && pick[4] !== 'all') intent = 'collect';
    asked = pick[4] === 'all' ? '' : pick[4];
    reply = waAnswer_(who, intent, card, asked);
  } else if ((tap || /^\s*[0-9٠-٩۰-۹]+\s*$/.test(String(text || ''))) && WA_PICK_INTENTS_.indexOf(intent) >= 0 && waPickCities_(who).length > 1) {
    // a sales question tapped from the menu, by someone who sees more than one city: whole company or which city
    pickFor = intent; intent = 'pick';
    reply = waPickText_(who, lang, pickFor, null);
  } else if ((m.type === 'image' && m.image && m.image.id) || (m.type === 'document' && m.document && m.document.id && /pdf|image/i.test(String(m.document.mime_type || '')))) {
    // a bank slip sent on WhatsApp (2026-12-16): the server downloads it, keeps it as this person's slip, then the
    // assistant offers the deposit with Confirm / Cancel; nothing is banked until they tap Confirm
    var md = m.image || m.document;
    if (waAiOn_(c) && (user.role === 'collector' || user.role === 'admin')) {
      intent = 'ai_slip';
      (WA_SLIP_JOBS_ = WA_SLIP_JOBS_ || []).push({ userId: user.id, from: String(m.from), lang: lang, mediaId: String(md.id).slice(0, 200),
        mime: String(md.mime_type || '').slice(0, 100), caption: String(md.caption || '').slice(0, 500), name: String(md.filename || '').slice(0, 120) });
      reply = waAiT_(lang).slip;
    } else { intent = 'slip_off'; reply = waAiT_(lang).noSlip; }
  } else if (m.type === 'audio' && m.audio && m.audio.id) {
    // a voice note: the server downloads and transcribes it, then the assistant answers in the language spoken
    if (waVoiceOn_(c)) {
      intent = 'ai_voice';
      (WA_AI_JOBS_ = WA_AI_JOBS_ || []).push({ userId: user.id, from: String(m.from), text: '', lang: lang, voice: true,
        audioId: String(m.audio.id).slice(0, 200), mime: String(m.audio.mime_type || '').slice(0, 100) });
      reply = waAiT_(lang).listen;
    } else { intent = 'voice_off'; reply = waAiT_(lang).noVoice; }
  } else if (!tap && ((intent === 'help' && String(text || '').trim().split(/\s+/).length <= 3) || intent === 'report' || intent === 'cash') && waPlace_(who, text)) {
    // a city, area or branch alone ("الرياض", "فرع النسيم"), or a report or cash asked for one: the report and
    // the cash answers are about the person, so a place turns them into that place's sales or collections
    intent = intent === 'cash' ? 'collect' : 'yday';
    asked = String(text);
    reply = waAnswer_(who, intent, card, text);
  } else if (!WA_WALL_RE_.test(String(text || '')) && waAiWanted_(c, intent, text, tap)) {
    // a free question: answered by the assistant right after this run (waAiAnswer_), this only says "one moment"
    intent = 'ai';
    (WA_AI_JOBS_ = WA_AI_JOBS_ || []).push({ userId: user.id, from: String(m.from), text: String(text).slice(0, 1500), lang: lang });
    reply = waAiT_(lang).wait;
  } else if (intent === 'help' && waIsQuestion_(intent, text, tap)) {
    // a free question while the assistant is off: say so, then the menu (it used to be the menu alone)
    reply = waAiT_(lang).off + '\n\n' + waAnswer_(who, intent, card, '');
    offNote = ' ai_off';
  } else { asked = tap ? '' : String(text || ''); reply = waAnswer_(who, intent, card, asked); }
  // the designed reply: the menu as a tap list, an answer as its picture card with three buttons;
  // plain text when Meta refuses it (or pairing/stop/start, which have nothing to tap)
  var r = null, rich = '';
  if (WA_WALL_RE_.test(String(text || ''))) {
    r = waSendWallpaper_(m.from, lang);
    if (r && r.ok) { logAudit_('whatsapp_bot', user.id, 'wallpaper ' + lang); return true; }
  }
  if (intent === 'pick' || WA_MENU_ALL_.indexOf(intent) >= 0) waSticker_(m.from, who, intent);
  if (intent === 'help') { r = waSendMenu_(m.from, who, reply, !tap && !pick); rich = 'menu'; }
  else if (intent === 'group') { r = waSendGroup_(m.from, who, Number(grp[1])); rich = 'group'; }
  else if (intent === 'pick') { r = waSendPick_(m.from, who, lang, pickFor, pickCities); rich = 'pick' + (pickCities ? '-branch' : '-city'); }
  else if (WA_MENU_ALL_.indexOf(intent) >= 0 && card.page && (waCardUrl_(card.page) || intent === 'full')) {
    // one message an answer (2026-12-28, the owner: Meta counts each one): the full report as a PDF with a few lines
    // under it, and no picture (the owner, the same day)
    rich = 'pdf';
    r = waCardUrl_(card.page) ? waQueueAnswer_(m.from, lang, intent, reply, card, who.id, m.id) : null;
  }
  else if (WA_MENU_ALL_.indexOf(intent) >= 0) {
    // no file to make (nothing entered yet): the same words, on their own
    if (card.d) { r = waSendAnswerDoc_({ to: m.from, msg: waAnswerMsg_(lang, intent, reply, card) }); rich = 'words'; }
    else { r = waSendAnswer_(m.from, lang, intent, reply, card.spec); rich = card.spec ? 'card' : 'buttons'; }
    if (r && r.ok && card.vspec && waVideoQueue_(m.from, who, intent, { vspec: card.vspec })) rich += '+video';
  }
  if (!r || !r.ok) { if (r) rich += ' refused ' + (r.code || '') + ' ' + (r.error || ''); r = waSendText_(m.from, intent === 'full' ? waT_(lang).fNoPic + '\n\n' + reply : reply); }
  logAudit_('whatsapp_bot', user.id, intent + offNote + ' ' + lang + (rich ? ' ' + rich.trim() : '') + (r.ok ? '' : ' (reply failed ' + (r.code || '') + ')'));
  return true;
}

// ---------- The place picker (the owner, 2026-12-14) ----------
// A sales question tapped from the menu by someone who sees more than one city asks first: the whole company
// or a city; a city then asks: the whole city or one of its branches. Meta allows 10 rows in a list, so a city
// list shows the 9 with the most branches and a branch list the first 9; any other is typed by name.
var WA_PICK_INTENTS_ = ['today', 'yday', 'mtd', 'lastm', 'monthly', 'full', 'collect', 'compare', 'cash', 'pending'];
var WA_PICK_T_ = {
  ar: { q: 'لأي نطاق تريد {what}؟', qc: '{what} في {city}: المدينة كاملة أم فرع منها؟', all: 'الشركة كاملة', allD: 'كل المدن والفروع',
    city: 'المدينة كاملة', cityD: 'كل فروع {city}', br: 'عدد الفروع', btn: 'اختر', cities: 'المدن', branches: 'الفروع',
    more: 'أو اكتب اسم المدينة أو الفرع.', txt: 'أرسل اسم المدينة أو الفرع، أو "{all}".' },
  en: { q: 'Which scope for {what}?', qc: '{what} in {city}: the whole city or one branch?', all: 'Whole company', allD: 'Every city and branch',
    city: 'Whole city', cityD: 'Every branch in {city}', br: 'Branches', btn: 'Choose', cities: 'Cities', branches: 'Branches',
    more: 'Or type a city or branch name.', txt: 'Send a city or branch name, or "{all}".' },
  ur: { q: '{what} کس دائرے کے لیے؟', qc: '{city} میں {what}: پورا شہر یا ایک برانچ؟', all: 'پوری کمپنی', allD: 'تمام شہر اور برانچیں',
    city: 'پورا شہر', cityD: '{city} کی تمام برانچیں', br: 'برانچیں', btn: 'منتخب کریں', cities: 'شہر', branches: 'برانچیں',
    more: 'یا شہر یا برانچ کا نام لکھیں۔', txt: 'شہر یا برانچ کا نام بھیجیں، یا "{all}"۔' }
};
// the active branches by city
function waPickBranches_(user) {
  // company-wide roles only: everyone else's answers are already scoped to their own branches
  var by = Object.create(null);
  if (!user || !isCompanyWide_(user.role)) return by;
  readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) {
    if (!l || !l.id || l.active === false || !l.city) return;
    (by[l.city] = by[l.city] || []).push(l);
  });
  return by;
}
function waPickCities_(user) {
  var by = waPickBranches_(user);
  return Object.keys(by).sort(function (a, b) { return by[b].length - by[a].length || (a < b ? -1 : 1); });
}
function waPickText_(user, lang, intent, city) {
  city = String(city || '').split('~')[0];
  var P = WA_PICK_T_[lang] || WA_PICK_T_.en, T = waT_(lang), what = String(T.btn[intent] || intent);
  var by = waPickBranches_(user);
  var names = city ? (by[city] || []).map(function (l) { return waTrName_(l.name, lang); }) : waPickCities_(user).map(function (c) { return waTrName_(c, lang); });
  return (city ? fill_(P.qc, { what: what, city: waTrName_(city, lang) }) : fill_(P.q, { what: what })) + '\n\n' + names.map(function (n) { return '• ' + n; }).join('\n') + '\n\n' + fill_(P.txt, { all: city ? waTrName_(city, lang) : P.all });
}
// Every city and branch reachable (the owner, 2026-12-14: not all branches showed): a list holds 10 rows, so a long
// list goes in pages of 8 with a 'more' row; the page rides on the row id as <city>~<page> (cities: ~<page>).
function waSendPick_(to, user, lang, intent, city) {
  var P = WA_PICK_T_[lang] || WA_PICK_T_.en, T = waT_(lang), what = String(T.btn[intent] || intent);
  var pg = String(city || '').split('~'), page = Math.max(0, parseInt(pg[1], 10) || 0); city = pg[0];
  var PM = { ar: ['➡️ فروع أخرى', '➡️ مدن أخرى', 'صفحة {n} من {t}'], en: ['➡️ More branches', '➡️ More cities', 'Page {n} of {t}'], ur: ['➡️ مزید برانچیں', '➡️ مزید شہر', 'صفحہ {n} از {t}'] }[lang] || ['➡️ More', '➡️ More', '{n}/{t}'];
  var paged = function (list, mk, moreTitle, moreId) {
    if (list.length <= 9) return { rows: list.map(mk), note: '' };
    var per = 8, pages = Math.ceil(list.length / per), p = page % pages, part = list.slice(p * per, p * per + per).map(mk);
    part.push({ id: moreId((p + 1) % pages), title: waCut_(moreTitle, 24), description: waCut_(fill_(PM[2], { n: (p + 1) % pages + 1, t: pages }), 72) });
    return { rows: part, note: fill_(PM[2], { n: p + 1, t: pages }) };
  };
  var id = function (k, v) { return waCut_(k + ':' + intent + ':' + lang + ':' + v, 200); };
  var by = waPickBranches_(user), rows, title, body, pb, pc;
  if (city) {
    var cn = waTrName_(city, lang), brs = (by[city] || []).slice().sort(function (a, b) { return String(a.name) < String(b.name) ? -1 : 1; });
    rows = [{ id: id('p', '#city:' + city), title: waCut_('\uD83C\uDFD9\uFE0F ' + P.city, 24), description: waCut_(fill_(P.cityD, { city: cn }), 72) }]
      .concat((pb = paged(brs, function (l) { return { id: id('p', '#loc:' + l.id), title: waCut_('\uD83C\uDFEA ' + waTrName_(l.name, lang), 24) }; }, PM[0], function (n) { return id('c', city + '~' + n); })).rows);
    title = P.branches;
    body = fill_(P.qc, { what: what, city: cn }) + (pb.note ? '\n' + pb.note + ' · ' + P.more : '');
  } else {
    var cs = waPickCities_(user);
    rows = [{ id: id('p', 'all'), title: waCut_('\uD83C\uDF10 ' + P.all, 24), description: waCut_(P.allD, 72) }]
      .concat((pc = paged(cs, function (c) { return { id: id('c', c), title: waCut_('\uD83D\uDCCD ' + waTrName_(c, lang), 24), description: waCut_(P.br + ': ' + by[c].length, 72) }; }, PM[1], function (n) { return id('c', '~' + n); })).rows);
    title = P.cities;
    body = fill_(P.q, { what: what }) + (pc.note ? '\n' + pc.note + ' · ' + P.more : '');
  }
  return waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), type: 'interactive',
    interactive: { type: 'list', body: { text: waCut_(body, 1024) }, action: { button: waCut_(P.btn, 20), sections: [{ title: waCut_(title, 24), rows: rows }] } } });
}

// ---------- The designed reply: buttons, a tap list, a picture card ----------
// Meta's limits: 3 reply buttons, a button title 20 characters, a list's button 20, a row title 24, its
// description 72, a body 1024.
var WA_NEXT_ = ['pending', 'cash', 'today', 'report', 'yday'];
function waCut_(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function waBtnId_(intent, lang) { return 'i:' + intent + ':' + lang; }
// two other questions and the menu
function waButtons_(lang, intent) {
  var T = waT_(lang), ks = WA_NEXT_.filter(function (k) { return k !== intent; }).slice(0, 2).concat(['help']);
  return ks.map(function (k) { return { type: 'reply', reply: { id: waBtnId_(k, lang), title: waIconTitle_(k, T.btn[k], 20) } }; });
}
// One message, always. spec: its picture (a full page holds every figure, so the words under it may be shortened to
// Meta's 1,024); asked: what the question was, for the PDF button. Longer words with no full picture go as plain text.
var WA_PDF_BTN_ = { ar: '📄 ملف PDF', en: '📄 Get the PDF', ur: '📄 PDF فائل' };
var WA_FOOT_PIC_ = { ar: 'Best Gas · افتح الصورة للتقرير الكامل', en: 'Best Gas · Open the picture for the full report', ur: 'Best Gas · مکمل رپورٹ کے لیے تصویر کھولیں' };
var WA_MENU_WORD_ = { ar: '↩️ أرسل *القائمة* لبقية التقارير.', en: '↩️ Send *menu* for the other reports.', ur: '↩️ باقی رپورٹوں کے لیے *menu* بھیجیں۔' };
function waFit_(body, max, tail) {   // whole lines only, with the tail
  var out = '', end = tail ? '\n\n' + tail : '';
  String(body || '').split('\n').every(function (l) { var n = out ? out + '\n' + l : l; if ((n + end).length > max) return false; out = n; return true; });
  // a heading whose rows did not fit is not left hanging
  out = out.replace(/\s+$/, '');
  if (out && out.length < String(body).replace(/\s+$/, '').length) out = out.replace(/\n+(?:\S+ )?\*[^*\n]+\*$/, '');
  return (out || waCut_(body, max - end.length)).replace(/\s+$/, '') + end;
}
function waSendAnswer_(to, lang, intent, body, spec, asked) {
  var url = spec ? waCardUrl_(spec) : '', full = !!(url && spec.page), btns = waButtons_(lang, intent);
  body = String(body || '');
  // the direction marks added on the way out count too, so a little room is kept for them
  if (full) body = waFit_(waStyle_(body), 1024 - body.split('\n').length - 4, '');
  else if (body.length > 1000) return waSendText_(to, waFit_(body, 3900, WA_MENU_WORD_[lang] || WA_MENU_WORD_.en));
  if (full && asked != null && String(asked).length <= 200)
    btns = [{ type: 'reply', reply: { id: 'd:' + intent + ':' + lang + ':' + asked, title: waCut_(WA_PDF_BTN_[lang] || WA_PDF_BTN_.en, 20) } }, btns[0], btns[btns.length - 1]];
  var it = { type: 'button', body: { text: waCut_(full ? body : waStyle_(body), 1024) }, footer: { text: waCut_((full ? WA_FOOT_PIC_ : WA_FOOT_)[lang] || WA_FOOT_.en, 60) }, action: { buttons: btns } };
  if (url) it.header = { type: 'image', image: { link: url } };
  return waPost_({ laid: true, messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), type: 'interactive', interactive: it });
}
// ---------- The short answer over its PDF (2026-12-28, the owner: "no need the pic if we can get the pdf") ----------
// The PDF carries every figure, so the chat holds only what is read at a glance: the title, one headline figure,
// a plain line per figure, the list, and one sentence of insight. s is already laid out (waStyle_).
var WA_SAR_ = { ar: 'ريال', en: 'SAR', ur: 'ریال' };
function waBrief_(s, lang, intent) {
  var ltr = /^\u200E/m.test(String(s || '').replace(/^(> |- |\d+\. )/gm, ''));
  var L = String(s || '').split('\n').map(function (x) { return x.replace(/[\u200E\u200F]/g, '').replace(/\s+$/, ''); });
  L = L.map(function (x) { return x.replace(/^\uD83D\uDDBC\uFE0F? /, '\uD83D\uDCC4 '); });   // a file now, not a picture
  var out = [], hero = false, items = 0, tip = '', act = '', mode = '', m, q;
  var plain = function (t) { return String(t).replace(/[*_]/g, '').trim(); };
  var gap = function () { if (out.length && out[out.length - 1] !== '') out.push(''); };
  // a label without its icon and without the note in brackets
  var lab = function (t) { return plain(t).replace(/^[^\w\u0600-\u06FF]+/, '').replace(/\s*\([^)]*\)\s*$/, ''); };
  var row = function (name, fig, more) { out.push(lab(name) + ': *' + plain(fig).replace(/\s+(?:ريال|SAR|ریال)$/, '') + '*' + (more ? '  ' + more.trim() : '')); };
  for (var i = 0; i < L.length; i++) {
    var t = L[i].trim(), n1 = (L[i + 1] || '').trim(), n2 = (L[i + 2] || '').trim();
    if (!t) { if (mode !== 'tip' && mode !== 'act') gap(); continue; }
    if (/^https?:\/\//.test(t) || (/^_.*_$/.test(t) && /^https?:\/\//.test(n1))) continue;   // the app's address
    if (/^\uD83D\uDD2D/.test(t)) { mode = 'tip'; continue; }                                   // the outlook
    if (/^\uD83D\uDCA1\s*\*[^*]+\*$/.test(t)) { mode = 'act'; continue; }                      // the recommendations
    if (/^\uD83D\uDCA1/.test(t)) continue;                                                      // how to ask for more
    if (mode === 'tip' && /^- /.test(t)) { tip = tip || t.slice(2); continue; }
    if (mode === 'act' && (m = /^\d+\. (.+)$/.exec(t))) { act = act || m[1]; continue; }
    if (mode === 'tip' || mode === 'act') { mode = ''; gap(); }
    // a key total in a block: the first is the headline, the others are rows
    if ((m = /^> (\S+ \*[^*]+\*)$/.exec(t)) && (q = /^> \*([^*]+)\*(.*)$/.exec(n1))) {
      var note = /^> _.+_$/.test(n2) ? plain(n2.slice(2)) : ''; i += note ? 2 : 1;
      if (!hero) {
        gap(); hero = true;
        out.push('> *' + q[1].trim() + (/[A-Za-z\u0600-\u06FF]/.test(q[1]) ? '' : ' ' + (WA_SAR_[lang] || WA_SAR_.en)) + '*');
        out.push('> ' + lab(m[1]) + (note ? ' · ' + note : '')); gap();
      } else { if (out[out.length - 1] === '' && items) out.pop(); row(m[1], q[1], note && '(' + note + ')'); items++; }
      continue;
    }
    // a comparison: now and the change; the figure before is in the PDF. Nothing then and nothing now: left out
    if (/^\S+ \*[^*]+\*$/.test(t) && (q = /^> \*([^*]+)\*(.*)$/.exec(n1)) && /^> _/.test(n2)) {
      i += 2; if (!q[2].trim() && !/[1-9]/.test(q[1]) && !/[1-9]/.test(n2)) continue;
      if (out[out.length - 1] === '' && items) out.pop();
      row(t, q[1], q[2]); items++; continue;
    }
    // a month (or the period) with its figures under it: one line
    if (/^(\S+ )?\*[^*]+\*(\s+_[^_]*_)?$/.test(t) && (q = /^[^-\d>*:：][^:：*]*[:：]\s*\*([^*]*\d[^*]*)\*(.*)$/.exec(n1)) && n2.indexOf(' · ') >= 0) {
      if (out[out.length - 1] === '' && items) out.pop();
      if (!/^\*/.test(t)) gap();
      row(/\*([^*]+)\*/.exec(t)[1], q[1], q[2].replace(/\s*_\([^)]*\)_\s*$/, '')); items++;
      while (i + 1 < L.length && L[i + 1].trim()) i++;
      continue;
    }
    // "🏦 POS sales:  *603.00*": a plain row; one that says "none" is left out
    if (!/^[-*_>\d]/.test(t) && (m = /^([^\w\u0600-\u06FF]+)([^*:：]+)[:：]\s+(.+)$/.exec(t))) {
      if (!/\d/.test(m[3])) { if (out[out.length - 1] === '') out.pop(); if (!items) gap(); continue; }
      if (out[out.length - 1] === '' && items) out.pop();
      out.push(lab(m[2]) + ': ' + (m[3].indexOf('*') < 0 ? '*' + m[3].trim() + '*' : m[3].trim())); items++; continue;
    }
    // the currency is said once, on the headline
    if (/^_.*_$/.test(t)) { out.push(t.replace(/ · [^·]*(?:ريال|SAR|ریال)[^·]*(?=_$)/i, '')); continue; }
    if (/^(\S+ )?\*[^*]+\*$/.test(t)) { gap(); items = 0; }
    out.push(L[i]);
  }
  // one thing to do beats one thing to know; "all as usual" is neither
  Object.keys(WA_V_).forEach(function (k) { if (act === WA_V_[k].rOk) act = ''; });
  if (['pending', 'cash', 'collect'].indexOf(intent) >= 0) tip = '';   // a sales trend says nothing about these
  var end = act || tip; if (end) { gap(); out.push('\uD83D\uDCA1 _' + plain(end) + '_'); }
  var res = out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
  return ltr ? res.split('\n').map(function (x) { return waMark_(x, '\u200E'); }).join('\n') : res;
}
// ---------- The answer's words (2026-12-28, the owner: "still bad"; chosen by a design review) ----------
// waAnswer_ leaves its raw figures in out.d and this writes the message from them, so nothing is read back out of a
// finished text (that is how the monthly change once lost the days it was compared with). A quoted band holds the title,
// the date and the place; then one bold total; bold only on titles, totals and subtotals; "- " rows; one closing note.
// WhatsApp has no fonts, sizes or colours: the layout is all there is.
var WA_RD_ = {
  ar: { today: 'مبيعات اليوم حتى الآن', yday: 'مبيعات أمس', mtd: 'مبيعات هذا الشهر حتى أمس', lastm: 'مبيعات الشهر الماضي', range: 'المبيعات', compare: 'مقارنة المبيعات', monthly: 'المبيعات شهراً بشهر',
    cash: 'نقديتك', pending: 'ما ينتظرك الآن', collect: 'تقرير التحصيل', full: 'التقرير الكامل', report: 'تقريرك',
    dToday: 'اليوم ', dYday: 'أمس ', vs: 'مقابل ', from: 'من ', to: ' إلى ', total: 'إجمالي المبيعات', totalY: 'إجمالي مبيعات أمس', totalN: 'إجمالي ', totalT: 'مبيعات اليوم حتى الآن',
    up: 'أعلى {p} من {b}', down: 'أقل {p} من {b}', same: 'بلا تغيير عن {b}', up0: 'أعلى {p}', down0: 'أقل {p}', same0: 'بلا تغيير', none: 'لا رقم سابق للمقارنة',
    bDay: 'اليوم السابق', bToday: 'أمس كاملاً', bWeek: 'الأيام السبعة قبلها', bLastm: 'الشهر الذي قبله', bW: 'الأسبوع الذي قبله', bM: 'الشهر الذي قبله', bQ: 'الربع الذي قبله', bMtd: 'مقابل نفس الأيام من الشهر الماضي',
    entered: 'الفروع التي أدخلت: {n} من {m}', branches: 'الفروع: {n}', part: 'الإجمالي غير مكتمل بعد', pos: 'مبيعات الشبكة', top: 'الأعلى مبيعاً', topY: 'الأعلى مبيعاً أمس', byBranch: 'مبيعات الفروع',
    months: 'الأشهر', mTo: ' حتى أمس', best: 'أعلى شهر', noSales: 'لا مبيعات مسجلة', held: 'معك الآن', heldS: 'مستلَم ولم يُسلَّم بعد', toRec: 'عمليات بانتظار استلامك', toRecA: 'مبلغها', got: 'استلمته اليوم', dep: 'أودعته اليوم',
    disp: 'خلافات مفتوحة تخصك', notDep: 'غير مودَع في الشركة كلها', items: 'عدد البنود', count: 'العدد', amount: 'المبلغ', more: 'أنواع أخرى في الملف', nothing: 'لا شيء ينتظرك الآن',
    cTotal: 'إجمالي طلبات التحصيل', cN: 'عدد الطلبات', cDep: 'أُودع في البنك', cRate: 'نسبة الإيداع', cRem: 'المتبقي', cShort: 'عجز عند الاستلام', cWhere: 'أين المتبقي الآن', cOpen: 'كل النقد غير المودَع حتى الآن', cBy: 'المتبقي حسب المحصل', cOth: 'محصلون آخرون', cNone: 'لا طلبات تحصيل في هذا اليوم', cNoneR: 'لا طلبات تحصيل في هذه الفترة',
    nowH: 'الوضع الآن', out: 'نقد لم يُودَع بعد', wait: 'بنود تنتظرك', me: 'معك', colY: 'متبقي التحصيل من أمس', w: 'الأسبوع الماضي', m: 'الشهر الماضي', q: 'الربع الماضي', soFar: 'اليوم حتى الآن', tSales: 'مبيعات اليوم',
    last7: 'آخر 7 أيام', sep: '، ',
    rMissing: ['فروع لم تُدخل أمس: {n}', '{names}'], rHeld: ['نقدية معك: {v} ريال', 'سلّمها أو أودعها اليوم'], rPending: ['بنود تنتظرك: {n}', 'أقدمها: {what}'],
    rDrop: ['{b}: المبيعات أقل {p}', 'آخر 7 أيام مقابل السبعة قبلها'], rRise: ['{b}: المبيعات أعلى {p}', 'آخر 7 أيام مقابل السبعة قبلها'], rOut: ['نقد غير مودَع: {v} ريال', 'يعادل مبيعات أيام عددها: {d}'],
    rZero: ['أيام بلا مبيعات في آخر أسبوع: {n}', 'تأكد أن كل الأيام أُدخلت'], rHigh: ['غداً {wd}: من أقوى الأيام', 'أعلى {p} من المتوسط'], rLow: ['غداً {wd}: من أضعف الأيام', 'أقل {p} من المتوسط'],
    footM: 'المبالغ بالريال السعودي · Best Gas', foot: 'تحصيل النقدية · Best Gas', wd: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'] },
  en: { today: 'Sales today so far', yday: 'Sales yesterday', mtd: 'Sales this month to yesterday', lastm: 'Sales last month', range: 'Sales', compare: 'Sales comparison', monthly: 'Sales month by month',
    cash: 'Your cash', pending: 'Waiting for you now', collect: 'Collection report', full: 'Full report', report: 'Your report',
    dToday: 'Today, ', dYday: 'Yesterday, ', vs: 'against ', from: '', to: ' to ', total: 'Total sales', totalY: 'Total sales yesterday', totalN: 'Total, ', totalT: 'Sales today so far',
    up: 'Up {p} from {b}', down: 'Down {p} from {b}', same: 'No change from {b}', up0: 'Up {p}', down0: 'Down {p}', same0: 'No change', none: 'No earlier figure to compare',
    bDay: 'the day before', bToday: 'all of yesterday', bWeek: 'the 7 days before', bLastm: 'the month before', bW: 'the week before', bM: 'the month before', bQ: 'the quarter before', bMtd: 'against the same days last month',
    entered: 'Branches entered: {n} of {m}', branches: 'Branches: {n}', part: 'The total is not complete yet', pos: 'POS sales', top: 'Top branches', topY: 'Top branches yesterday', byBranch: 'Sales by branch',
    months: 'Months', mTo: ' to yesterday', best: 'Best month', noSales: 'No sales recorded', held: 'Holding now', heldS: 'Received, not passed on yet', toRec: 'Waiting for you to receive', toRecA: 'Their amount', got: 'Received today', dep: 'Deposited today',
    disp: 'Open disputes involving you', notDep: 'Not deposited, whole company', items: 'Items in total', count: 'Count', amount: 'Amount', more: 'Other kinds in the file', nothing: 'Nothing is waiting for you now',
    cTotal: 'Total collection requests', cN: 'Requests', cDep: 'Banked', cRate: 'Share banked', cRem: 'Remaining', cShort: 'Short on receipt', cWhere: 'Where the rest is now', cOpen: 'All cash not yet banked', cBy: 'Not banked, by collector', cOth: 'Other collectors', cNone: 'No collection requests on this day', cNoneR: 'No collection requests in this period',
    nowH: 'Right now', out: 'Cash not yet deposited', wait: 'Items waiting for you', me: 'You are holding', colY: 'Left to bank from yesterday', w: 'Last week', m: 'Last month', q: 'Last quarter', soFar: 'Today so far', tSales: 'Sales today',
    last7: 'Last 7 days', sep: ', ',
    rMissing: ['Branches with no entry yesterday: {n}', '{names}'], rHeld: ['Cash you are holding: {v} SAR', 'Hand it over or deposit it today'], rPending: ['Items waiting for you: {n}', 'Oldest: {what}'],
    rDrop: ['{b}: sales down {p}', 'Last 7 days against the 7 before'], rRise: ['{b}: sales up {p}', 'Last 7 days against the 7 before'], rOut: ['Cash not deposited: {v} SAR', 'Equal to {d} days of sales'],
    rZero: ['Days with no sales in the last 7 days: {n}', 'Check that every day was entered'], rHigh: ['Tomorrow, {wd}: a strong day', '{p} above the average'], rLow: ['Tomorrow, {wd}: a quiet day', '{p} below the average'],
    footM: 'Best Gas · Amounts in Saudi riyals', foot: 'Best Gas · Cash Collection', wd: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] },
  ur: { today: 'آج اب تک کی فروخت', yday: 'گزشتہ کل کی فروخت', mtd: 'اس مہینے کل تک کی فروخت', lastm: 'پچھلے مہینے کی فروخت', range: 'فروخت', compare: 'فروخت کا موازنہ', monthly: 'مہینہ وار فروخت',
    cash: 'آپ کی نقدی', pending: 'آپ کے لیے باقی کام', collect: 'وصولی رپورٹ', full: 'مکمل رپورٹ', report: 'آپ کی رپورٹ',
    dToday: 'آج، ', dYday: 'گزشتہ کل، ', vs: 'بمقابلہ ', from: '', to: ' سے ', total: 'مجموعی فروخت', totalY: 'گزشتہ کل کی مجموعی فروخت', totalN: 'مجموعی فروخت، ', totalT: 'آج اب تک کی فروخت',
    up: '{b} سے {p} زیادہ', down: '{b} سے {p} کم', same: '{b} کے برابر', up0: '{p} زیادہ', down0: '{p} کم', same0: 'کوئی تبدیلی نہیں', none: 'موازنے کے لیے پچھلا عدد نہیں',
    bDay: 'پچھلے دن', bToday: 'گزشتہ پورے دن', bWeek: 'اس سے پہلے کے 7 دنوں', bLastm: 'اس سے پچھلے مہینے', bW: 'اس سے پچھلے ہفتے', bM: 'اس سے پچھلے مہینے', bQ: 'اس سے پچھلی سہ ماہی', bMtd: 'پچھلے مہینے کے انہی دنوں کے مقابلے',
    entered: 'اندراج کرنے والی برانچیں: {m} میں سے {n}', branches: 'برانچیں: {n}', part: 'مجموعہ ابھی مکمل نہیں', pos: 'کارڈ سے فروخت', top: 'سب سے زیادہ فروخت', topY: 'گزشتہ کل سب سے زیادہ فروخت', byBranch: 'برانچ وار فروخت',
    months: 'مہینے', mTo: ' کل تک', best: 'بہترین مہینہ', noSales: 'کوئی فروخت درج نہیں', held: 'اس وقت آپ کے پاس', heldS: 'وصول شدہ، ابھی آگے نہیں دی گئی', toRec: 'وصول کرنے کے لیے باقی', toRecA: 'ان کی رقم', got: 'آج وصول کی', dep: 'آج جمع کرائی',
    disp: 'آپ سے متعلق کھلے تنازعات', notDep: 'پوری کمپنی میں جمع نہیں ہوئی', items: 'کل کام', count: 'تعداد', amount: 'رقم', more: 'فائل میں دیگر اقسام', nothing: 'اس وقت آپ کے لیے کچھ باقی نہیں',
    cTotal: 'وصولی کی کل درخواستیں', cN: 'درخواستیں', cDep: 'بینک میں جمع', cRate: 'جمع کا تناسب', cRem: 'باقی', cShort: 'وصولی میں کمی', cWhere: 'باقی رقم اب کہاں ہے', cOpen: 'اب تک جمع نہ ہونے والی نقدی', cBy: 'محصل کے لحاظ سے باقی', cOth: 'دیگر محصل', cNone: 'اس دن وصولی کی کوئی درخواست نہیں', cNoneR: 'اس مدت میں وصولی کی کوئی درخواست نہیں',
    nowH: 'اس وقت', out: 'ابھی جمع نہ ہونے والی نقدی', wait: 'آپ کے باقی کام', me: 'آپ کے پاس', colY: 'گزشتہ کل کی باقی وصولی', w: 'پچھلا ہفتہ', m: 'پچھلا مہینہ', q: 'پچھلی سہ ماہی', soFar: 'آج اب تک', tSales: 'آج کی فروخت',
    last7: 'پچھلے 7 دن', sep: '، ',
    rMissing: ['گزشتہ کل اندراج نہ کرنے والی برانچیں: {n}', '{names}'], rHeld: ['آپ کے پاس نقدی: {v} ریال', 'آج آگے دیں یا جمع کرائیں'], rPending: ['آپ کے باقی کام: {n}', 'سب سے پرانا: {what}'],
    rDrop: ['{b}: فروخت {p} کم', 'پچھلے 7 دن، ان سے پہلے کے 7 دنوں کے مقابلے'], rRise: ['{b}: فروخت {p} زیادہ', 'پچھلے 7 دن، ان سے پہلے کے 7 دنوں کے مقابلے'], rOut: ['جمع نہ ہونے والی نقدی: {v} ریال', 'اتنے دنوں کی فروخت کے برابر: {d}'],
    rZero: ['پچھلے 7 دنوں میں بغیر فروخت کے دن: {n}', 'یقینی بنائیں کہ ہر دن درج ہوا'], rHigh: ['آنے والا کل، {wd}: مضبوط دن', 'اوسط سے {p} زیادہ'], rLow: ['آنے والا کل، {wd}: کمزور دن', 'اوسط سے {p} کم'],
    footM: 'رقوم سعودی ریال میں · Best Gas', foot: 'کیش کلیکشن · Best Gas', wd: ['اتوار', 'پیر', 'منگل', 'بدھ', 'جمعرات', 'جمعہ', 'ہفتہ'] }
};
var WA_RD_ICON_ = { today: '📊', yday: '📊', mtd: '📊', lastm: '📊', compare: '📈', monthly: '🗓️', cash: '💰', pending: '📋', collect: '💼', full: '📄', report: '🧾' };
function waRdLang_(lang) { return WA_RD_[lang] ? lang : 'en'; }
// "Sunday 27 Dec 2026"; a range "1 to 27 Dec 2026"; never slashes or dashes, which change places in Arabic
function waRdDay_(d, lang, noWd, noYear) {
  var R = WA_RD_[lang], mn = WA_MONTHS_[lang][Number(d.slice(5, 7)) - 1];
  return (noWd ? '' : R.wd[new Date(d + 'T12:00:00Z').getUTCDay()] + ' ') + Number(d.slice(8, 10)) + ' ' + mn + (noYear ? '' : ' ' + d.slice(0, 4));
}
function waRdRange_(a, b, lang, noYear) {
  var R = WA_RD_[lang]; if (a === b) return waRdDay_(a, lang, noYear, noYear);
  var sameM = a.slice(0, 7) === b.slice(0, 7), sameY = a.slice(0, 4) === b.slice(0, 4);
  return R.from + (sameM ? String(Number(a.slice(8, 10))) : waRdDay_(a, lang, true, sameY || noYear)) + R.to + waRdDay_(b, lang, true, noYear);
}
function waRdNamedDay_(a, b, lang) {   // today and yesterday say so
  var R = WA_RD_[lang];
  return (a !== b ? '' : a === todayRiyadh_() ? R.dToday : a === yesterdayRiyadh_() ? R.dYday : '') + waRdRange_(a, b, lang);
}
// {w: words, dot}; null when there is nothing before to compare with
function waRdChange_(now, before, R, basis) {
  if (!(Math.abs(before) > 0.004)) return null;
  var p = (now - before) / Math.abs(before) * 100, k = Math.abs(p) < 0.05 ? 'same' : p > 0 ? 'up' : 'down';
  return { k: k, w: fill_(R[k + (basis ? '' : '0')], { p: Math.abs(p).toFixed(1) + '%', b: basis || '' }), dot: p >= 5 ? '🟢 ' : p <= -5 ? '🔴 ' : '' };
}
function waRdM_(n) { return (Number(n) < -0.004 ? WA_LRM_ + '-' : '') + waMoney_(n); }   // waMoney_ drops the sign; the mark keeps the minus before its figure
function waRdNote_(d, lang) {
  var R = WA_RD_[lang], v = d.vis, m = waRdM_, i, a;
  if (!v) return null;
  var skip = { cash: 'rHeld', pending: 'rPending' }[d.i];
  for (i = 0; i < (v.acts || []).length; i++) {
    a = v.acts[i]; if (a.k === skip) continue;
    var x = { n: a.n, v: a.v == null ? '' : m(a.v), p: a.p == null ? '' : (Math.round(Math.abs(a.p) * 1000) / 10).toFixed(1) + '%', d: a.d, b: a.b ? waRdName_(a.b, lang) : '',
      wd: a.wd == null ? '' : R.wd[a.wd], what: a.kind ? (waT_(lang).kinds[a.kind] || a.kind) : '',
      names: (a.names || []).slice(0, 3).map(function (n) { return waRdName_(n, lang); }).join(R.sep) + ((a.names || []).length > 3 ? '…' : '') };
    var two = R[a.k]; if (!two) continue;
    var more = a.k === 'rPending' && !a.kind || a.k === 'rMissing' && !x.names ? '' : fill_(two[1], x);
    return ['📌 *' + fill_(two[0], x) + '*'].concat(more ? [more] : []);
  }
  if (!v.trend || { cash: 1, pending: 1, collect: 1, mtd: 1, lastm: 1 }[d.i]) return null;
  var t = v.trend, y = yesterdayRiyadh_(), c = waRdChange_(t.last7Days, t.previous7Days, R);
  return ['💡 *' + R.last7 + (c ? ': ' + (lang === 'en' ? c.w.charAt(0).toLowerCase() + c.w.slice(1) : c.w) : '') + '*',
    waRdRange_(waAddDays_(y, -6), y, lang, true) + ': ' + m(t.last7Days), waRdRange_(waAddDays_(y, -13), waAddDays_(y, -7), lang, true) + ': ' + m(t.previous7Days)];
}
function waRdName_(n, lang) {
  var s = String(waTrName_(n || '', lang) || '—').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
  return s + (lang === 'en' ? /[\u0600-\u06FF]/.test(s) ? WA_LRM_ : '' : /[A-Za-z]/.test(s) ? WA_RLM_ : '');
}
// the money of a sales answer, in the order it is worked out
function waRdMoney_(sd, lang) {
  var R = WA_RD_[lang], G = WA_LG_[lang], m = waRdM_, o = [];
  if (sd.plusT > 0.004) o.push('*' + G.plusT + ': ' + m(sd.plusT) + '*', '*' + G.fullT + ': ' + m(sd.full) + '*');
  if (sd.lessT > 0.004) o.push('*' + G.lessT + ': ' + m(sd.lessT) + '*');
  o.push('*' + G.toCollect + ': ' + m(sd.toCollect) + '*', '- ' + R.pos + ': ' + m(sd.dep), '*' + G.cashLeft + ': ' + m(sd.net) + '*');
  return o;
}
function waRender_(d, lang) {
  lang = waRdLang_(lang);
  var R = WA_RD_[lang], T = waT_(lang), G = WA_LG_[lang], m = waRdM_, B = [], sar = ' ' + T.sar;
  var add = function (lines, drop) { lines = lines.filter(Boolean); if (lines.length) B.push({ l: lines, drop: drop || 0 }); };
  var sec = function (h, rows) { rows = rows.filter(Boolean); if (rows.length) add([h].concat(rows)); };
  var cap = function (s) { s = String(s || '').replace(/[*_~`]/g, '').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
  var band = function (title, dates, icon, noPlace) {
    add(['> ' + (icon || WA_RD_ICON_[d.i]) + ' *' + title + '*'].concat(dates.map(function (x) { return '> ' + x; }), !noPlace && d.scope ? ['> ' + cap(d.scope)] : []));
  };
  var branchesLine = function (sd, missing) {
    if (missing == null) return [fill_(R.branches, { n: sd.branches.length })];
    var s = fill_(R.entered, { n: sd.branches.length, m: sd.branches.length + missing });
    return missing > 0 ? ['*' + s + '*', R.part] : [s];
  };
  var top = function (sd, h) {
    var br = sd.branches.filter(function (b) { return b.v > 0.004; });
    if (sd.branches.length > 1 && br.length) add(['*' + h + '*'].concat(br.slice(0, 3).map(function (b, i) { return (i + 1) + '. ' + waRdName_(b.name, lang) + ': ' + m(b.v); })), 2);
  };
  var qty = function (sd) {
    if (!sd.products.length) return;
    add(['*' + G.qtyT + ': ' + waQty_(sd.products.reduce(function (s, p) { return s + p.units; }, 0)) + '*']
      .concat(sd.products.slice(0, 3).map(function (p) { return '- ' + waRdName_(p.name, lang) + ': ' + waQty_(p.units); })), 1);
  };
  var y = yesterdayRiyadh_(), today = todayRiyadh_(), c, sd;
  var thisM = function (p) { return p.to.slice(0, 7) === today.slice(0, 7); };   // on the 1st, "this month to yesterday" is the whole month before
  var late = !d.rng && (d.vis && d.vis.acts || []).some(function (a) { return a.k === 'rMissing'; });   // a branch has not entered yesterday yet
  var basisOf = function (p) { return !p || p.label === T.pYday ? R.bDay : p.label === T.pToday ? R.bToday : p.label === T.pWeek ? R.bWeek : p.label === T.pLastM || p.label === T.pMonth && !thisM(p) ? R.bLastm : ''; };
  var headChange = function (now, before, basis, open) {   // the change always names what it is against; no colour while branches are still missing
    var c = waRdChange_(now, before, R, basis);
    if (c && open) c.dot = ''; return !c ? [] : basis ? [c.dot + c.w] : [c.dot + c.w, R.bMtd];
  };
  var note = waRdNote_(d, lang), noteWait = !!note && note[0].indexOf(R.rPending[0].split('{')[0]) >= 0;
  if (d.i === 'today' || d.i === 'yday' || d.i === 'mtd' || d.i === 'lastm') {
    sd = d.sd;
    band(d.rng ? (d.rng.label === T.pMonth ? thisM(d.rng) ? R.mtd : R.lastm : d.rng.label === T.pLastM ? R.lastm : R.range) : R[d.i], [d.rng ? waRdRange_(d.rng.from, d.rng.to, lang) : waRdDay_(d.day, lang)]);
    if (!sd.branches.length) add(['*' + R.noSales + '*']);
    else {
      add(['*' + R.total + '*', '*' + m(sd.gross) + sar + '*'].concat(headChange(sd.gross, d.prev ? d.prev.gross : 0, d.rng ? basisOf(d.rng) : d.i === 'today' ? R.bToday : R.bDay, d.i === 'today' || d.missing > 0 || d.i === 'yday' && late), branchesLine(sd, d.missing)));
      add(waRdMoney_(sd, lang)); qty(sd); top(sd, R.top);
    }
  } else if (d.i === 'compare') {
    var a = d.cm.a, b = d.cm.b, p = d.p;
    band(R.compare, [waRdNamedDay_(p.from, p.to, lang), R.vs + waRdRange_(p.pFrom, p.pTo, lang).slice(p.pFrom === p.pTo ? 0 : R.from.length)]);
    if (!(a.gross > 0.004) && !(b.gross > 0.004)) add(['*' + R.noSales + '*']);
    else {
      add(['*' + R.total + '*', '*' + m(a.gross) + sar + '*'].concat(b.gross > 0.004 ? headChange(a.gross, b.gross, basisOf(p), p.to === today || p.to === y && late) : [R.none]));
      var one = function (label, x, z, bold, f) {
        if (!(Math.abs(x) > 0.004) && !(Math.abs(z) > 0.004)) return;
        var ch = waRdChange_(x, z, R), s = label + ': ' + (f || m)(x);
        add([bold ? '*' + s + '*' : s, ch ? ch.w : R.none]);
      };
      if (a.plusT > 0.004 || b.plusT > 0.004) one(G.fullT, a.full, b.full, true);
      one(G.lessT, a.lessT, b.lessT, true); one(G.toCollect, a.toCollect, b.toCollect, true); one(R.pos, a.dep, b.dep); one(G.cashLeft, a.net, b.net, true);
      var units = function (s) { return s.products.reduce(function (t, x) { return t + x.units; }, 0); };
      one(G.qtyT, units(a), units(b), true, waQty_);
      if (!d.oneBranch && a.branches.length > 1) {
        var was = Object.create(null); b.branches.forEach(function (r) { was[r.name] = r.v; });
        add(['*' + (a.branches.length > 5 ? R.top : R.byBranch) + '*'].concat(a.branches.slice(0, 5).map(function (r, i) {
          var ch = waRdChange_(r.v, was[r.name] || 0, R), w = ch ? ch.w : R.none;
          return (i + 1) + '. ' + waRdName_(r.name, lang) + ': ' + m(r.v) + ' · ' + (lang === 'en' ? w.charAt(0).toLowerCase() + w.slice(1) : w);
        })), 2);
      }
    }
  } else if (d.i === 'monthly') {
    var ml = d.ml, rows = ml.rows, last = rows[rows.length - 1], full = rows.filter(function (r) { return !r.s.partial; }), mon = function (r) { return waMonthName_(r.s.ym, lang); };
    var mOnly = function (r) { return WA_MONTHS_[lang][Number(r.s.ym.slice(5, 7)) - 1]; };
    band(R.monthly, [waRdRange_(d.from, d.to, lang)]);
    if (!rows.length) add(['*' + R.noSales + '*']);
    else {
      add(['*' + R.totalN + (d.n === 2 && lang === 'ar' ? 'آخر شهرين' : (d.n >= 11 ? T.mSpan : T.mSpanFew).replace('{n}', d.n)) + '*', '*' + m(ml.gross) + sar + '*']);
      var show = rows.slice(-12);
      add(['*' + R.months + '*'].concat(show.map(function (r) { return '- ' + mon(r) + (r.s.partial ? R.mTo : '') + ': ' + m(r.gross); })));
      if (last.s.partial && (c = waRdChange_(last.gross, last.prev || 0, R))) add([c.dot + mOnly(last) + (lang === 'en' ? ' ' + c.w.charAt(0).toLowerCase() + c.w.slice(1) : ' ' + c.w), R.vs + waRdRange_(last.s.pFrom, last.s.pTo, lang, true).slice(last.s.pFrom === last.s.pTo ? 0 : R.from.length)]);
      if (full.length > 1 && (c = waRdChange_(full[full.length - 1].gross, full[full.length - 2].gross, R)))
        add([mOnly(full[full.length - 1]) + ' ' + (lang === 'en' ? c.w.charAt(0).toLowerCase() + c.w.slice(1) : c.w), R.vs + mon(full[full.length - 2])]);
      add(['*' + R.best + ': ' + mon(ml.best) + '*', m(ml.best.gross) + sar + (ml.best.s.partial ? R.mTo : '')]);
      if (full.length > 1) add(['- ' + T.mAvg + ': ' + m(full.reduce(function (t, r) { return t + r.gross; }, 0) / full.length)], 1);
    }
  } else if (d.i === 'cash') {
    band(R.cash, [waRdNamedDay_(today, today, lang)], '', true);
    add(['*' + R.held + '*', '*' + m(d.held) + sar + '*', R.heldS]);
    add(['- ' + R.toRec + ': ' + d.toRecN, d.toRecN && !blindReceipt_() ? '- ' + R.toRecA + ': ' + m(d.toRecAmt) + sar : '', '- ' + R.got + ': ' + m(d.got) + sar, d.depShow ? '- ' + R.dep + ': ' + m(d.dep) + sar : '', d.disp ? '- ' + R.disp + ': ' + d.disp : '']);
    if (d.out != null) add(['*' + R.notDep + ': ' + m(d.out) + '*']);
  } else if (d.i === 'pending') {
    band(d.order.length ? R.pending : R.nothing, [waRdNamedDay_(today, today, lang)], d.order.length ? '' : '✅');
    if (d.order.length > 1) add(['*' + R.items + ': ' + d.order.reduce(function (s, k) { return s + d.by[k].count; }, 0) + '*']);
    d.order.slice(0, 6).forEach(function (k) { var x = d.by[k]; add(['*' + (T.kinds[k] || k) + '*', '- ' + R.count + ': ' + x.count, x.amount > 0.004 ? '- ' + R.amount + ': ' + m(x.amount) + sar : '']); });
    if (d.order.length > 6) add(['- ' + R.more + ': ' + (d.order.length - 6)]);
  } else if (d.i === 'collect') {
    var cl = d.cl;
    band(R.collect, [waRdNamedDay_(d.p.from, d.p.to, lang)]);
    if (!cl.n) add(['*' + (d.p.from === d.p.to ? R.cNone : R.cNoneR) + '*']);
    else {
      add(['*' + R.cTotal + '*', '*' + m(cl.total) + sar + '*', R.cN + ': ' + cl.n]);
      add(['- ' + R.cDep + ': ' + m(cl.dep), '- ' + R.cRate + ': ' + (cl.total > 0.004 ? (cl.dep / cl.total * 100).toFixed(1) : '0.0') + '%', '*' + R.cRem + ': ' + m(cl.rem) + '*', cl.shortT > 0.004 ? '*' + R.cShort + ': ' + m(cl.shortT) + '*' : '']);
      if (cl.stages.length) add(['*' + R.cWhere + '*'].concat(cl.stages.map(function (x) { return '- ' + x[0][1] + ': ' + m(x[2]); })));
    }
    if (cl.openN) {
      add(['*' + R.cOpen + '*', '*' + m(cl.open) + sar + '*', R.cN + ': ' + cl.openN]);
      if (cl.byCol.length) add(['*' + R.cBy + '*'].concat(cl.byCol.slice(0, 3).map(function (x, i) { return (i + 1) + '. ' + waRdName_(x[0], lang) + ': ' + m(x[1]); }), cl.byCol.length > 3 ? ['- ' + R.cOth + ' ' + (cl.byCol.length - 3) + ': ' + m(cl.byCol.slice(3).reduce(function (t, x) { return t + x[1]; }, 0))] : []), 2);
    }
  } else if (d.i === 'full') {
    sd = d.sd;
    band(R.full, [waRdNamedDay_(y, y, lang)]);
    if (sd && sd.branches.length) {
      add(['*' + R.totalY + '*', '*' + m(sd.gross) + sar + '*'].concat(headChange(sd.gross, d.prev ? d.prev.gross : 0, R.bDay, d.missing > 0 || late), branchesLine(sd, d.missing)));
      add(['- ' + R.pos + ': ' + m(sd.dep), '*' + G.cashLeft + ': ' + m(sd.net) + '*', d.colRem > 0.004 ? '- ' + R.colY + ': ' + m(d.colRem) : '']);
    } else if (sd) add(['*' + R.noSales + '*']);
    sec('*' + R.nowH + '*', [d.out != null ? '- ' + R.out + ': ' + m(d.out) : d.held > 0.004 ? '- ' + R.me + ': ' + m(d.held) : '', noteWait ? '' : '- ' + R.wait + ': ' + d.pendN]);
    d.per.forEach(function (x) {
      if (!(x.g > 0.004) && !(x.pg > 0.004)) return;
      var ch = waRdChange_(x.g, x.pg, R, { w: R.bW, m: R.bM, q: R.bQ }[x.k]);
      // on the first day of a week, month or quarter the one that just ended is not the one shown: its dates speak then
      var q = function (s) { return Number(s.slice(0, 4)) * 4 + Math.floor((Number(s.slice(5, 7)) - 1) / 3); }, nx = waAddDays_(x.to, 1);
      var last = x.k === 'w' ? today < waAddDays_(nx, 7) : x.k === 'm' ? nx.slice(0, 7) === today.slice(0, 7) : q(nx) === q(today);
      add(['*' + (last ? R[x.k] : R.total) + ': ' + m(x.g) + '*', x.k === 'm' ? waMonthName_(x.from.slice(0, 7), lang) : x.k === 'q' ? R.from + WA_MONTHS_[lang][Number(x.from.slice(5, 7)) - 1] + R.to + waMonthName_(x.to.slice(0, 7), lang) : waRdRange_(x.from, x.to, lang, true), ch ? ch.w : '']);
    });
  } else if (d.i === 'report') {
    var f = d.f; sd = f.company && f.yd && f.salesY > 0.004 ? f.yd : null;
    band(R.report, [waRdNamedDay_(today, today, lang)], '', !f.company);
    if (sd) {
      add(['*' + R.totalY + '*', '*' + m(sd.gross) + sar + '*', waRdDay_(y, lang)].concat(headChange(sd.gross, f.salesYPrev || 0, R.bDay, f.missingY > 0), branchesLine(sd, f.missingY)));
      add(waRdMoney_(sd, lang)); qty(sd); top(sd, R.topY);
      sec('*' + R.soFar + '*', [f.sales != null ? '- ' + R.tSales + ': ' + m(f.sales) : '', f.outstanding != null ? '- ' + R.out + ': ' + m(f.outstanding) : '', f.pendingN && !noteWait ? '- ' + R.wait + ': ' + f.pendingN : '', f.held > 0.004 ? '- ' + R.me + ': ' + m(f.held) : '']);
    } else {
      add(f.sales != null ? ['*' + R.totalT + '*', '*' + m(f.sales) + sar + '*'] : ['*' + R.held + '*', '*' + m(f.held) + sar + '*']);
      add([f.sales != null && f.held > 0.004 ? '- ' + R.me + ': ' + m(f.held) : '', f.toRecN ? '- ' + R.toRec + ': ' + f.toRecN : '', f.toRecN && !blindReceipt_() ? '- ' + R.toRecA + ': ' + m(f.toRecAmt) : '', f.got > 0.004 ? '- ' + R.got + ': ' + m(f.got) : '',
        f.dep > 0.004 ? '- ' + R.dep + ': ' + m(f.dep) : '', f.outstanding != null ? '- ' + R.out + ': ' + m(f.outstanding) : '', f.pendingN && !noteWait ? '- ' + R.wait + ': ' + f.pendingN : '']);
    }
  } else return null;
  if (note) add(note, note[0].indexOf('💡') === 0 ? 3 : 0);
  // the marks that keep each line in its own direction; a percentage needs its own or the sign jumps to the other side
  var mark = lang === 'en' ? WA_LRM_ : WA_RLM_;
  var text = function () {
    return B.map(function (b) { return b.l.map(function (l) {
      l = lang === 'en' ? l.replace(/([\u0600-\u06FF])(?=(?:: | · |$))/g, '$1' + WA_LRM_) : l.replace(/(\d[\d,.]*%)/g, WA_LRM_ + '$1');
      return waMark_(l, mark);
    }).join('\n'); }).join('\n\n');
  };
  // too long for one message: whole blocks go, the least needed first (they are all in the file); never a total or a task
  var out = text();
  for (var k = 1; k <= 3 && out.length > 1024; k++) { B = B.filter(function (b) { return b.drop !== k; }); out = text(); }
  if (out.length > 1024 && d.i === 'monthly') { B[2].l = B[2].l.slice(0, 1).concat(B[2].l.slice(-6)); out = text(); }
  while (out.length > 1024 && B.length > 2) { B.splice(B.length - (note ? 2 : 1), 1); out = text(); }
  return { body: out, foot: /\d\.\d\d(?!\d|%)/.test(out) ? R.footM : R.foot };
}
function waRdButtons_(lang, intent) {   // the same three, as words
  var T = waT_(lang);
  return waButtons_(lang, intent).map(function (b) { b.reply.title = waCut_(T.btn[b.reply.id.split(':')[1]] || b.reply.title, 20); return b; });
}
// The file is named by the days its figures cover, in Latin letters (Arabic and digits change places in a file name)
function waFileName_(intent, d) {
  var t = todayRiyadh_(), y = yesterdayRiyadh_(), p = d && (d.rng || d.p), r = p ? (p.from === p.to ? p.to : p.from + '-to-' + p.to) : d && d.day || y;
  var n = !d ? intent + '-' + t : intent === 'compare' ? 'Comparison-' + r + '-vs-' + (p.pFrom === p.pTo ? p.pTo : p.pFrom + '-to-' + p.pTo) : intent === 'monthly' ? 'Monthly-Sales-' + d.from.slice(0, 7) + '-to-' + d.to.slice(0, 7)
    : intent === 'cash' ? 'My-Cash-' + t : intent === 'pending' ? 'Waiting-' + t : intent === 'collect' ? 'Collections-' + r : intent === 'full' ? 'Full-Report-' + y : intent === 'report' ? 'Daily-Report-' + t : 'Sales-' + r;
  return 'BestGas-' + n + '.pdf';
}
// The answer waits for its PDF (about 15 seconds, the chat shows "typing") and goes as one message with it. Only noted
// here: the server makes the file and calls waSendAnswerDoc_.
// the message under the file; the older shortened text when the figures are not there or something in them failed
function waAnswerMsg_(lang, intent, body, card) {
  var r = null;
  try { r = card.d ? waRender_(card.d, lang) : null; } catch (e) { if (e && e.replay) throw e; console.error('whatsapp words ' + intent + ': ' + e); }
  if (r) return { body: r.body, foot: r.foot, buttons: waRdButtons_(waRdLang_(lang), intent) };
  var b = waBrief_(waStyle_(String(body || '')), lang, intent);
  return { body: waFit_(b, 1024 - b.split('\n').length - 4, ''), foot: WA_FOOT_[lang] || WA_FOOT_.en, buttons: waButtons_(lang, intent) };
}
function waQueueAnswer_(to, lang, intent, body, card, userId, msgId) {
  waPdfQueue_(to, lang, intent, card.page, card.news, userId, card.d);
  WA_PAGE_JOBS_[WA_PAGE_JOBS_.length - 1].msg = waAnswerMsg_(lang, intent, body, card);
  if (msgId) waPost_({ messaging_product: 'whatsapp', status: 'read', message_id: String(msgId), typing_indicator: { type: 'text' } });
  return { ok: true };
}
// with the file; without it when it could not be made or Meta refuses it; plain words at the last. Never silence.
function waSendAnswerDoc_(e) {
  if (!e || !e.to || !e.msg || !e.msg.body) return { ok: false, error: 'invalid_input' };
  var send = function (doc) {
    var it = { type: 'button', body: { text: waCut_(e.msg.body, 1024) }, footer: { text: waCut_(e.msg.foot, 60) }, action: { buttons: e.msg.buttons } };
    if (doc) it.header = { type: 'document', document: doc };
    return waPost_({ laid: true, messaging_product: 'whatsapp', recipient_type: 'individual', to: String(e.to), type: 'interactive', interactive: it });
  };
  var r = /^https:\/\//.test(String(e.link || '')) ? send({ link: String(e.link), filename: String(e.filename || 'BestGas.pdf').slice(0, 120) }) : null;
  if (!r || !r.ok) r = send(null);
  return r.ok ? r : waPost_({ laid: true, messaging_product: 'whatsapp', recipient_type: 'individual', to: String(e.to), type: 'text', text: { preview_url: false, body: String(e.msg.body).slice(0, 4000) } });
}
// a report picture on its own, for the evening report (waRunDaily_): its words as the caption. No picture address (Apps Script, the
// tests): null, and the summary goes as text.
function waSendPage_(to, lang, body, spec) {
  var url = waCardUrl_(spec);
  if (!url) return null;
  var cap = String(body || '') + '\n\n' + waT_(lang).fCap;
  // a full report is several phone-size pages (2026-12-16, the owner: sharp, fits the phone, scroll down): page 1
  // goes now with the caption; the server sends the rest after this reply (asking it here took a replay per page)
  var first = waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), type: 'image', image: { link: url, caption: waCut_(cap, 1024) } });
  // (pages after the first: switched off with the 2x pages, reverted 2026-12-16 after the webhook outage)
  return first;
}
// the same report as a sharp PDF (2026-12-23, the owner: "if it can be pdf to keep the resolution high"): only noted
// here; the server makes it after the reply and sends it with waSendDoc_. Not for the morning broadcast (one per user).
var WA_PDF_T_ = { ar: '📄 نسخة PDF عالية الوضوح', en: '📄 Sharp PDF copy', ur: '📄 واضح پی ڈی ایف کاپی' };
function waPdfQueue_(to, lang, intent, spec, news, userId, d) {
  if (!spec || !spec.page) return;
  if (news) { try { spec = waPaperPage_(spec, news, lang); } catch (eN) { /* the plain report still goes */ } }
  (WA_PAGE_JOBS_ = WA_PAGE_JOBS_ || []).push({ to: String(to), lang: lang, spec: spec, cars: news && news.carDay && userId && spec.paper ? { userId: userId, day: news.carDay, place: news.place } : undefined, filename: waFileName_(intent, d),
    caption: (WA_PDF_T_[lang] || WA_PDF_T_.en) + (spec.title ? '\n' + spec.title : '') });
}
// the file somebody tapped for could not be made: said in words, or they would wait for it (server.mjs waPdfQueue)
var WA_PDF_FAIL_ = { ar: 'تعذّر إعداد ملف PDF الآن. حاول بعد دقيقة.', en: 'The PDF could not be made just now. Try again in a minute.', ur: 'PDF ابھی نہیں بن سکی۔ ایک منٹ بعد دوبارہ کوشش کریں۔' };
function waPdfFail_(e) { return e && e.to ? waSendText_(e.to, WA_PDF_FAIL_[e.lang] || WA_PDF_FAIL_.en) : { ok: false }; }
// an icon before each menu row and reply button; the title stays within Meta's limit with it, and a
// right-to-left mark keeps an Arabic or Urdu title reading from the right after the icon
var WA_ICONS_ = { mtd: '\uD83D\uDCC6', lastm: '\uD83D\uDDC2\uFE0F', pending: '\u23F3', cash: '\uD83D\uDCB5', today: '\uD83D\uDCC8', yday: '\uD83D\uDCC5', report: '\uD83D\uDCCA',
  help: '\uD83D\uDCCB', full: '\uD83D\uDDBC\uFE0F', collect: '\uD83C\uDFE6', compare: '\u2696\uFE0F', monthly: '\uD83D\uDDD3\uFE0F' };
function waIconTitle_(k, title, max) {
  var ic = WA_ICONS_[k], t = String(title == null ? '' : title);
  if (!ic) return waCut_(t, max);
  var rtl = /[\u0600-\u06FF]/.test(t) ? WA_RLM_ : '';
  return rtl + ic + ' ' + waCut_(t, max - ic.length - 1 - rtl.length);
}
// the company card above the menu (the owner, 2026-12-14: "add spaces with co logo"): Meta's tap list cannot carry
// a picture, so the logo goes as its own picture just before it, only when the person wrote (a tap on Menu
// does not repeat it), and once a day per person
var WA_LOGO_URL_ = 'assets/og-card.png';
var WA_MENU_GROUP_KEYS_ = [['pending', 'cash', 'collect'], ['today', 'yday', 'mtd', 'lastm', 'monthly'], ['report', 'full', 'compare']];
var WA_MENU_GROUPS_ = { ar: ['💵 النقدية والتحصيل', '📈 المبيعات', '📊 التقارير والمقارنة'], en: ['💵 Cash & collections', '📈 Sales', '📊 Reports & comparison'],
  ur: ['💵 نقد اور وصولی', '📈 فروخت', '📊 رپورٹیں اور موازنہ'] };
var WA_BRAND_ = { ar: '🔥 الناقل الأفضل للغاز', en: '🔥 Best Gas', ur: '🔥 بیسٹ گیس' };
var WA_FOOT_ = { ar: 'Best Gas · تحصيل النقدية', en: 'Best Gas · Cash Collection', ur: 'Best Gas · کیش کلیکشن' };
// Motion in the chat (the owner, 2026-12-14): WhatsApp plays animated stickers, so each answer opens with one
// (drawn once by tools/make-wa-stickers.mjs, served from assets/wa/, so nothing is drawn while the person waits).
// One sticker of a kind per person every two minutes, so moving between cities does not flood the chat.
var WA_STICKER_OF_ = { today: 'sales', yday: 'sales', mtd: 'sales', lastm: 'sales', monthly: 'sales', cash: 'cash', collect: 'bank',
  pending: 'pending', compare: 'compare', full: 'report', report: 'report', pick: 'pick', hello: 'hello' };
function waSticker_(to, user, kind) {
  return null;   // no stickers (2026-12-16, the owner: "no need stickers")
  var k = WA_STICKER_OF_[kind]; if (!k) return null;
  try {
    var cc = CacheService.getScriptCache(), ck = 'wastk_' + user.id + '_' + k;
    if (cc.get(ck)) return null;
    cc.put(ck, '1', 120);
    return waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), type: 'sticker',
      sticker: { link: String(DEFAULT_APP_URL).replace(/\/?$/, '/') + 'assets/wa/' + k + '.webp' } });
  } catch (e) { return null; }
}
// The chat background: WhatsApp lets only the person set a chat's wallpaper, so the bot sends the picture and the steps
var WA_WALL_T_ = {
  ar: '🎨 *خلفية Best Gas للمحادثة*\n\n١. افتح الصورة واحفظها في جوالك\n٢. في هذه المحادثة: ⋮ (أو اسم المحادثة) › السمة / خلفية المحادثة\n٣. اختر *صوري* ثم هذه الصورة\n\nأرسل *خلفية* في أي وقت لتصلك من جديد.',
  en: '🎨 *Best Gas chat background*\n\n1. Open the picture and save it to your phone\n2. In this chat: ⋮ (or the chat name) › Chat theme / Wallpaper\n3. Choose *My photos*, then this picture\n\nSend *wallpaper* any time to get it again.',
  ur: '🎨 *Best Gas چیٹ کا پس منظر*\n\n1. تصویر کھولیں اور فون میں محفوظ کریں\n2. اس چیٹ میں: ⋮ (یا چیٹ کا نام) › چیٹ تھیم / وال پیپر\n3. *میری تصاویر* چنیں، پھر یہ تصویر\n\nدوبارہ چاہیے تو *wallpaper* بھیجیں۔' };
var WA_WALL_HINT_ = { ar: '🎨 أرسل *خلفية* لتحصل على خلفية Best Gas للمحادثة', en: '🎨 Send *wallpaper* for the Best Gas chat background', ur: '🎨 Best Gas چیٹ پس منظر کے لیے *wallpaper* بھیجیں' };
var WA_WALL_RE_ = /^\s*(wallpaper|background|chat background|خلفية|خلفيه|خلفية المحادثة|وال ?پیپر|پس منظر)\s*$/i;
function waSendWallpaper_(to, lang) {
  return waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), type: 'image',
    image: { link: String(DEFAULT_APP_URL).replace(/\/?$/, '/') + 'assets/wa/wallpaper.png', caption: WA_WALL_T_[lang] || WA_WALL_T_.en } });
}
// The menu (the owner, 2026-12-15: "the design of categorisation very bad"): the company card on top, a short
// greeting and three buttons, one per group; a tap opens that group's own list (waSendGroup_). A number sent
// still picks the row by its place in WA_MENU_.
var WA_GROUP_ORDER_ = [1, 0, 2];                   // sales first, then cash and collections, then reports
var WA_GROUP_UI_ = {
  ar: { btn: ['💵 النقدية والتحصيل', '📈 المبيعات', '📊 التقارير'], head: ['💵 النقدية والتحصيل', '📈 تقارير المبيعات', '📊 التقارير والمقارنة'],
    body: ['نقديتك، وما ينتظرك، وأين وصل التحصيل.', 'اختر الفترة. يصلك كل تقرير صورةً كاملة بالأرقام والرسوم.', 'تقرير اليوم، والتقرير الكامل، والمقارنة بين الفترات.'],
    open: 'اختر تقريراً', back: '🏠 القائمة الرئيسية', backD: 'العودة إلى المجموعات الثلاث', ask: 'ماذا تريد أن ترى اليوم؟' },
  en: { btn: ['💵 Collections', '📈 Sales', '📊 Reports'], head: ['💵 Cash & collections', '📈 Sales reports', '📊 Reports & comparison'],
    body: ['Your cash, what is waiting for you, and where collections stand.', 'Pick a period. Each report comes as a full picture with figures and charts.', 'Today\'s report, the full report, and period against period.'],
    open: 'Choose a report', back: '🏠 Main menu', backD: 'Back to the three groups', ask: 'What would you like to see today?' },
  ur: { btn: ['💵 نقد اور وصولی', '📈 فروخت', '📊 رپورٹیں'], head: ['💵 نقد اور وصولی', '📈 فروخت کی رپورٹیں', '📊 رپورٹیں اور موازنہ'],
    body: ['آپ کا نقد، جو آپ کا منتظر ہے، اور وصولی کہاں تک پہنچی۔', 'مدت چنیں۔ ہر رپورٹ اعداد اور چارٹ کے ساتھ پوری تصویر میں آتی ہے۔', 'آج کی رپورٹ، مکمل رپورٹ، اور مدتوں کا موازنہ۔'],
    open: 'رپورٹ چنیں', back: '🏠 مرکزی مینو', backD: 'تینوں گروپوں پر واپس', ask: 'آج آپ کیا دیکھنا چاہیں گے؟' }
};
function waGroupKeys_(user, gi) { var mine = waMenuFor_(user); return (WA_MENU_GROUP_KEYS_[gi] || []).filter(function (k) { return mine.indexOf(k) >= 0; }); }
function waSendMenu_(to, user, body, withLogo) {
  var lang = userLang_(user), T = waT_(lang), U = WA_GROUP_UI_[lang] || WA_GROUP_UI_.en;
  if (withLogo) {
    try {
      // the waving sticker once a day per person: a greeting, not part of every menu
      var lc = CacheService.getScriptCache(), lk = 'walogo_' + user.id;
      if (lc.get(lk)) throw 0;
      lc.put(lk, '1', 72000);
      waSticker_(to, user, 'hello');
    } catch (eL) {}
  }
  var gs = WA_GROUP_ORDER_.filter(function (gi) { return waGroupKeys_(user, gi).length; });
  var hi = String(waHi_(T, '*' + firstName_(user.name) + '*')).split('\n')[0];
  var text = hi + '\n\n' + U.ask + (waAiOn_() ? '\n\n' + waAiT_(lang).hint : '') + '\n\n_' + T.stopHint + '_';
  return waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), type: 'interactive',
    interactive: { type: 'button',
      header: { type: 'image', image: { link: String(DEFAULT_APP_URL).replace(/\/?$/, '/') + WA_LOGO_URL_ } },
      body: { text: waCut_(text, 1024) },
      footer: { text: waCut_(WA_FOOT_[lang] || WA_FOOT_.en, 60) },
      action: { buttons: gs.map(function (gi) { return { type: 'reply', reply: { id: 'g:' + gi + ':' + lang, title: waCut_(U.btn[gi], 20) } }; }) } } });
}
// one group's list: its reports with a line on each, and the way back to the menu
function waSendGroup_(to, user, gi) {
  var lang = userLang_(user), T = waT_(lang), U = WA_GROUP_UI_[lang] || WA_GROUP_UI_.en, ks = waGroupKeys_(user, gi);
  if (!ks.length) return waSendMenu_(to, user, '', false);
  var rows = ks.map(function (k) { return { id: waBtnId_(k, lang), title: waIconTitle_(k, T.btn[k], 24), description: waCut_(T.menu[k], 72) }; })
    .concat([{ id: waBtnId_('help', lang), title: waCut_(U.back, 24), description: waCut_(U.backD, 72) }]);
  return waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to), type: 'interactive',
    interactive: { type: 'list', header: { type: 'text', text: waCut_(U.head[gi], 60) },
      body: { text: waCut_(U.body[gi], 1024) },
      footer: { text: waCut_(WA_FOOT_[lang] || WA_FOOT_.en, 60) },
      action: { button: waCut_(U.open, 20), sections: [{ title: waCut_(U.btn[gi].replace(/^\S+\s/, ''), 24), rows: rows }] } } });
}
// the same group as plain text, if the list cannot be sent
function waGroupText_(user, lang, gi) {
  var T = waT_(lang), U = WA_GROUP_UI_[lang] || WA_GROUP_UI_.en;
  return '*' + U.head[gi] + '*\n' + U.body[gi] + '\n\n' + waGroupKeys_(user, gi).map(function (k) { return '• ' + (WA_MENU_.indexOf(k) >= 0 ? (WA_MENU_.indexOf(k) + 1) + ' - ' : '') + T.btn[k]; }).join('\n');
}
// the card's address: the figures themselves, signed, drawn by the server (server/wa-card.mjs) when Meta
// fetches <WA_CARD_URL>/<data>.<sig>.png. The first version kept them in the cache under an id, and the
// request that draws the picture did not see them: Meta got a 404 and dropped the whole reply (131053,
// 2026-12-08). The server sets WA_CARD_URL and WA_CARD_KEY; without both (Apps Script) no picture.
function waCardUrl_(spec) {
  var p = scriptProps_(), base = String(p.WA_CARD_URL || '').replace(/\/+$/, ''), key = String(p.WA_CARD_KEY || '');
  if (!/^https:\/\//.test(base) || key.length < 16) return '';
  var json = JSON.stringify({ s: spec, t: Date.now() }), bytes = null;
  // a full page runs to a few kilobytes of figures: gzipped, the server sees the gzip header and unpacks it
  if (spec && spec.page && typeof Utilities.gzip === 'function') { try { bytes = Utilities.gzip(Utilities.newBlob(json)).getBytes(); } catch (eZ) { bytes = null; } }
  var data = Utilities.base64EncodeWebSafe(bytes || json).replace(/=+$/, '');
  return base + '/' + data + '.' + waHex_(Utilities.computeHmacSha256Signature(data, key)).slice(0, 32) + '.png';
}
function waDayShort_(day) { var p = String(day || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : String(day || ''); }
function waHeadPlain_(s) { return String(s || '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/[:：]\s*$/, '').trim(); }

// ---------- The chatbot's words ----------
var WA_T_ = {
  ar: {
    btn: { pending: 'ما ينتظرني', cash: 'نقديتي', today: 'مبيعات اليوم', yday: 'مبيعات أمس', report: 'تقرير اليوم', help: 'القائمة' }, listBtn: 'اختر ما تريد', listTitle: 'القائمة', cardSub: 'الناقل الأفضل للغاز',
    hi: 'أهلاً {name} 👋\nأنا مساعد تحصيل النقدية في شركة الناقل الأفضل للغاز. أرسل رقم ما تريد:',
    menu: { pending: 'ما ينتظرك الآن', cash: 'نقديتي (المستلم، بانتظار الاستلام، الموجود معي)', today: 'مبيعات اليوم', yday: 'مبيعات أمس', report: 'تقرير اليوم', help: 'هذه القائمة' },
    stopHint: 'أرسل «إيقاف» لإيقاف التقارير والتذكيرات، و«تشغيل» لإعادتها.', stopped: '🔕 أوقفنا التقارير والتذكيرات والتنبيهات على واتساب. أرسل «تشغيل» متى شئت لإعادتها.', started: '🔔 أعدنا التقارير والتذكيرات على واتساب.',
    needPair: '🔐 لربط رقمك: افتح التطبيق ← حسابي ← ربط واتساب، ثم أرسل الرمز المكوّن من 6 أرقام هنا.', paired: '✅ تم ربط رقمك بحسابك.',
    reportH: '🧾 تقريرك ليوم {day}:', reportNone: 'لا حركة تخصك اليوم.', sHeld: 'معك', sToRec: 'بانتظار استلامك', sGot: 'استلمت اليوم', sDep: 'أودعت اليوم', sSales: 'مبيعات اليوم', sPending: 'بنود تنتظرك', sOldest: 'أقدمها', sSalesY: 'مبيعات أمس', sSalesSoFar: 'مبيعات اليوم حتى الآن', sOut: 'نقد لم يُودَع بعد', sMissing: 'فروع بلا إدخال أمس',
    pending0: '✅ لا شيء ينتظرك الآن.', pendingH: '📋 ما ينتظرك الآن:',
    cashH: '💰 نقديتك:', heldNow: 'معك الآن (مستلَم ولم يُسلَّم بعد)', toReceive: 'بانتظار استلامك', gotToday: 'استلمته اليوم', depToday: 'أودعته اليوم', disputes: 'خلافات مفتوحة تخصك', notDep: 'غير مودَع في الشركة كلها',
    salesH: '📊 مبيعات {day} ({scope}):', salesNone: 'لا مبيعات مسجلة لـ {day} ({scope}).', gross: 'إجمالي المبيعات', cashS: 'نقداً', card: 'إيداعات الموازنات', vsPrev: 'عن اليوم السابق', branchesIn: 'الفروع التي أدخلت', of: 'من', topOne: 'الأعلى:', credit: 'آجل', net: 'صافي النقد المستحق', top: 'أعلى الفروع',
    today: 'اليوم', yday: 'أمس', scopeAll: 'كل الفروع', scopeArea: 'فروع منطقتك', scopeBranch: 'فرعك',
    noSales: 'تقارير المبيعات ليست ضمن صلاحيات دورك. يمكنك سؤالي عمّا ينتظرك أو عن نقديتك.',
    sar: 'ريال', more: '\nللتفاصيل افتح التطبيق: {link}', slow: 'رسائل كثيرة خلال وقت قصير. حاول بعد دقائق.',
    kinds: { transfer_approve: 'عمليات نقل بانتظار موافقتك', transfer_receive: 'عمليات نقل بانتظار تأكيد وصولها', transfer_rejected: 'عمليات نقل رُفضت', confirm_receipt: 'استلام نقدية مُرسلة إليك', deputy_validate: 'طلبات تحصيل بانتظار اعتمادك', deputy_batch: 'رفعات مناطق بانتظار اعتمادك', returned_fix: 'طلبات أُعيدت إليك للتصحيح', batch_rejected: 'رفعة رُفضت', send_ready: 'نقدية جاهزة لترسلها', car_handover: 'تسليم سيارة', dispute_open: 'خلافات مفتوحة', second_approval: 'موافقات ثانية', deposit_due: 'نقدية يجب إيداعها في البنك', purchases_due: 'مشتريات اليوم بانتظارك', count_approve: 'جرد بانتظار موافقتك', count_recount: 'جرد مطلوب إعادته', stock_short: 'مبيعات بلا مخزون', risk_high: 'بلاغات عالية الخطورة', diff_approve: 'فروقات استلام بانتظار موافقتك', deposit_confirm: 'إيداعات بانتظار تأكيدك', quote_approve: 'عروض أسعار بانتظار موافقتك', contract_approve: 'عقود بانتظار موافقتك', quote_returned: 'عروض أسعار أُعيدت إليك', contract_returned: 'عقود أُعيدت إليك', contract_renewal: 'عقود قاربت على الانتهاء', credit_over_limit: 'عملاء تجاوزوا حد الائتمان' }
  },
  en: {
    btn: { pending: 'Waiting for me', cash: 'My cash', today: 'Sales today', yday: 'Sales yesterday', report: "Today's report", help: 'Menu' }, listBtn: 'Choose', listTitle: 'Menu', cardSub: 'Best Gas',
    hi: 'Hello {name} 👋\nI am the Best Gas cash-collection assistant. Send the number of what you need:',
    menu: { pending: 'What is waiting for me', cash: 'My cash (received, to receive, holding)', today: 'Sales today', yday: 'Sales yesterday', report: 'Today\'s report', help: 'This menu' },
    stopHint: 'Send STOP to stop reports and reminders, START to get them again.', stopped: '🔕 Reports, reminders and alerts on WhatsApp are stopped. Send START any time to get them again.', started: '🔔 Reports and reminders on WhatsApp are back on.',
    needPair: '🔐 To link your number: open the app → My account → Link WhatsApp, then send the 6-digit code here.', paired: '✅ Your number is linked to your account.',
    reportH: '🧾 Your report for {day}:', reportNone: 'Nothing involving you today.', sHeld: 'Holding', sToRec: 'To receive', sGot: 'Received today', sDep: 'Deposited today', sSales: 'Sales today', sPending: 'Items waiting', sOldest: 'oldest', sSalesY: 'Sales yesterday', sSalesSoFar: 'Sales today so far', sOut: 'Cash not yet deposited', sMissing: 'Branches with no entries yesterday',
    pending0: '✅ Nothing is waiting for you right now.', pendingH: '📋 Waiting for you now:',
    cashH: '💰 Your cash:', heldNow: 'Holding now (received, not passed on)', toReceive: 'Waiting for you to receive', gotToday: 'Received today', depToday: 'Deposited today', disputes: 'Open disputes involving you', notDep: 'Not deposited, whole company',
    salesH: '📊 Sales {day} ({scope}):', salesNone: 'No sales recorded {day} ({scope}).', gross: 'Total sales', cashS: 'Cash', card: 'POS deposit sales', vsPrev: 'vs the day before', branchesIn: 'Branches reporting', of: 'of', topOne: 'Top:', credit: 'Credit', net: 'Net cash owed', top: 'Top branches',
    today: 'today', yday: 'yesterday', scopeAll: 'all branches', scopeArea: 'your area', scopeBranch: 'your branch',
    noSales: 'Sales reports are not part of your role. You can ask me what is waiting for you or about your cash.',
    sar: 'SAR', more: '\nDetails in the app: {link}', slow: 'Too many messages in a short time. Please try again in a few minutes.',
    kinds: { transfer_approve: 'Transfers to approve', transfer_receive: 'Transfers to confirm on arrival', transfer_rejected: 'Transfers refused', confirm_receipt: 'Cash sent to you to receive', deputy_validate: 'Collection requests to approve', deputy_batch: 'Area uploads to approve', returned_fix: 'Requests returned to you to fix', batch_rejected: 'Upload rejected', send_ready: 'Cash ready for you to send', car_handover: 'Car handover', dispute_open: 'Open disputes', second_approval: 'Second approvals', deposit_due: 'Cash to deposit at the bank', purchases_due: 'Today\'s purchases', count_approve: 'Stock counts to approve', count_recount: 'Counts to redo', stock_short: 'Sales without stock', risk_high: 'High-risk reports', diff_approve: 'Receipt differences to approve', deposit_confirm: 'Deposits to confirm', quote_approve: 'Quotations to approve', contract_approve: 'Contracts to approve', quote_returned: 'Quotations returned to you', contract_returned: 'Contracts returned to you', contract_renewal: 'Contracts due for renewal', credit_over_limit: 'Customers over their credit limit' }
  },
  ur: {
    btn: { pending: 'میرے باقی کام', cash: 'میری نقدی', today: 'آج کی فروخت', yday: 'کل کی فروخت', report: 'آج کی رپورٹ', help: 'فہرست' }, listBtn: 'منتخب کریں', listTitle: 'فہرست', cardSub: 'بیسٹ گیس',
    hi: 'السلام علیکم {name} 👋\nمیں بیسٹ گیس کیش کلیکشن اسسٹنٹ ہوں۔ جو چاہیے اس کا نمبر بھیجیں:',
    menu: { pending: 'میرے لیے کیا باقی ہے', cash: 'میری نقدی (وصول، وصول کرنی ہے، میرے پاس)', today: 'آج کی فروخت', yday: 'کل کی فروخت', report: 'آج کی رپورٹ', help: 'یہ فہرست' },
    stopHint: 'رپورٹیں اور یاد دہانیاں بند کرنے کے لیے «بند» بھیجیں، دوبارہ کے لیے «شروع»۔', stopped: '🔕 واٹس ایپ پر رپورٹیں، یاد دہانیاں اور الرٹ بند۔ دوبارہ کے لیے «شروع» بھیجیں۔', started: '🔔 واٹس ایپ پر رپورٹیں اور یاد دہانیاں دوبارہ چالو۔',
    needPair: '🔐 نمبر جوڑنے کے لیے: ایپ کھولیں ← میرا اکاؤنٹ ← واٹس ایپ جوڑیں، پھر 6 ہندسوں کا کوڈ یہاں بھیجیں۔', paired: '✅ آپ کا نمبر آپ کے اکاؤنٹ سے جڑ گیا۔',
    reportH: '🧾 {day} کی آپ کی رپورٹ:', reportNone: 'آج آپ سے متعلق کچھ نہیں۔', sHeld: 'آپ کے پاس', sToRec: 'وصول کرنی ہے', sGot: 'آج وصول', sDep: 'آج جمع', sSales: 'آج کی فروخت', sPending: 'باقی کام', sOldest: 'سب سے پرانا', sSalesY: 'کل کی فروخت', sSalesSoFar: 'آج اب تک کی فروخت', sOut: 'ابھی جمع نہیں ہوئی نقدی', sMissing: 'کل بغیر اندراج کی برانچیں',
    pending0: '✅ اس وقت آپ کے لیے کچھ باقی نہیں۔', pendingH: '📋 آپ کے لیے باقی:',
    cashH: '💰 آپ کی نقدی:', heldNow: 'اس وقت آپ کے پاس', toReceive: 'وصول کرنی ہے', gotToday: 'آج وصول کی', depToday: 'آج جمع کرائی', disputes: 'آپ سے متعلق کھلے تنازعات', notDep: 'پوری کمپنی میں جمع نہیں ہوئی',
    salesH: '📊 فروخت {day} ({scope}):', salesNone: '{day} کوئی فروخت درج نہیں ({scope})۔', gross: 'کل فروخت', cashS: 'نقد', card: 'POS جمع شدہ فروخت', vsPrev: 'پچھلے دن سے', branchesIn: 'رپورٹ کرنے والی برانچیں', of: 'میں سے', topOne: 'سب سے زیادہ:', credit: 'ادھار', net: 'واجب الادا خالص نقدی', top: 'سب سے زیادہ برانچیں',
    today: 'آج', yday: 'کل', scopeAll: 'تمام برانچیں', scopeArea: 'آپ کا علاقہ', scopeBranch: 'آپ کی برانچ',
    noSales: 'فروخت کی رپورٹ آپ کے کردار میں شامل نہیں۔ آپ باقی کام یا اپنی نقدی کے بارے میں پوچھ سکتے ہیں۔',
    sar: 'ریال', more: '\nتفصیل ایپ میں: {link}', slow: 'کم وقت میں بہت پیغامات۔ چند منٹ بعد کوشش کریں۔',
    kinds: { transfer_approve: 'منظوری کے منتظر ٹرانسفر', transfer_receive: 'پہنچنے کی تصدیق کے منتظر ٹرانسفر', transfer_rejected: 'مسترد ٹرانسفر', confirm_receipt: 'آپ کو بھیجی گئی نقدی وصول کریں', deputy_validate: 'منظوری کے لیے درخواستیں', deputy_batch: 'منظوری کے لیے اپ لوڈ', returned_fix: 'درستی کے لیے واپس', batch_rejected: 'اپ لوڈ مسترد', send_ready: 'بھیجنے کے لیے تیار نقدی', car_handover: 'گاڑی کی حوالگی', dispute_open: 'کھلے تنازعات', second_approval: 'دوسری منظوری', deposit_due: 'بینک میں جمع کرانی ہے', purchases_due: 'آج کی خریداری', count_approve: 'گنتی کی منظوری', count_recount: 'دوبارہ گنتی', stock_short: 'اسٹاک کے بغیر فروخت', risk_high: 'زیادہ خطرے کی رپورٹیں', diff_approve: 'وصولی کے فرق کی منظوری', deposit_confirm: 'جمع کی تصدیق', quote_approve: 'کوٹیشن کی منظوری', contract_approve: 'معاہدوں کی منظوری', quote_returned: 'واپس کی گئی کوٹیشن', contract_returned: 'واپس کیے گئے معاہدے', contract_renewal: 'تجدید کے قریب معاہدے', credit_over_limit: 'ادھار کی حد سے زیادہ گاہک' }
  }
};
// the greeting follows the clock in Riyadh (the owner, 2026-12-16): morning to noon, afternoon to five, then evening
var WA_GREET_ = { ar: ['صباح الخير', 'مساء الخير', 'مساء الخير'], en: ['Good morning', 'Good afternoon', 'Good evening'],
  ur: ['السلام علیکم، صبح بخیر', 'السلام علیکم، سہ پہر بخیر', 'السلام علیکم، شام بخیر'] };
function waGreet_(lang) {
  var h = Number(Utilities.formatDate(new Date(), 'Asia/Riyadh', 'H'));
  var g = WA_GREET_[lang] || WA_GREET_.en;
  return g[h >= 4 && h < 12 ? 0 : h >= 12 && h < 17 ? 1 : 2];
}
function waHi_(T, name) {
  var lang = 'en'; for (var k in WA_T_) if (WA_T_[k] === T) lang = k;
  return fill_(String(T.hi).replace(/^[^{\n]*\{name\}/, waGreet_(lang) + ' {name}'), { name: name });
}
function waT_(lang) { return WA_T_[lang] || WA_T_.en; }
function waLangOfT_(T) { for (var k in WA_T_) if (WA_T_[k] === T) return k; return 'en'; }

// The language a message is written in: letters only Urdu uses → ur; other Arabic script → ar (ur for an
// Urdu account, whose words share most letters); Latin letters → en; digits or symbols only → the account's.
function waMsgLang_(text, user) {
  var s = String(text || ''), own = userLang_(user);
  if (/[ٹڈڑںےۓھہ]/.test(s)) return 'ur';
  if (/[؀-ۿ]/.test(s)) return own === 'ur' ? 'ur' : 'ar';
  if (/[A-Za-z]/.test(s)) return 'en';
  return own;
}
// a copy of the user that words the answer in `lang`; the account itself is not changed
function waAsLang_(user, lang) {
  if (userLang_(user) === lang) return user;
  var o = {}; safeOwnKeys_(user).forEach(function (k) { o[k] = user[k]; });
  o.language = lang; o.languageChosen = true;
  return o;
}
var WA_MENU_ = ['pending', 'cash', 'today', 'yday', 'report', 'monthly', 'full'];
// the CEO and the system admin (and the other company-wide roles) also get the collection report and the
// comparison (the owner, 2026-12-08); anyone may ask for them by name, each answer scoped like its screen
// month to date and last month (the owner, 2026-12-14) come after, so the numbers 1-9 keep their rows
var WA_MENU_ALL_ = WA_MENU_.concat(['collect', 'compare', 'mtd', 'lastm']);
function waMenuFor_(user) { return user && isCompanyWide_(user.role) ? WA_MENU_ALL_ : WA_MENU_.concat(['mtd', 'lastm']); }
var WA_X_ = {
  ar: { btn: { collect: 'تقرير التحصيل', compare: 'تقرير المقارنة', monthly: 'الشهرية والنمو', mtd: 'الشهر حتى الآن', lastm: 'مبيعات الشهر الماضي' },
    menu: { mtd: 'من أول الشهر حتى أمس، مقارنة بنفس الأيام من الشهر الماضي', lastm: 'الشهر الماضي كاملاً، مقارنة بالشهر الذي قبله', collect: 'المُرسل للتحصيل، المودَع، المتبقي، ومع من', compare: 'المبالغ والكميات مقارنة بالفترة السابقة', monthly: 'المبيعات شهراً بشهر لآخر 12 شهراً مع نسبة التغيّر' },
    mH: 'المبيعات شهراً بشهر', mShare: 'من الإجمالي', mNet: 'صافي النقد', mBanked: 'أودع في البنك', mNotBanked: 'لم يودع بعد', mGrowth: 'النمو', mAvgGrowth: 'متوسط النمو الشهري', mSpan: 'آخر {n} شهراً', mSpanFew: 'آخر {n} أشهر', mToDate: 'حتى {day}', mSameDays: 'مقابل نفس أيام الشهر السابق', mTotal: 'إجمالي الفترة', mBest: 'أعلى شهر', mAvg: 'متوسط الشهر الكامل', mNone: 'لا مبيعات في هذه الأشهر.', mHint: '💡 لعدد آخر من الأشهر: «مبيعات شهرية 6».',
    colH: 'تقرير التحصيل', cmpH: 'تقرير المقارنة', pYday: 'أمس', pToday: 'اليوم', pWeek: 'آخر 7 أيام', pMonth: 'هذا الشهر حتى أمس', pMonthNow: 'هذا الشهر حتى الآن', pLastM: 'الشهر الماضي', pYear: 'العام الحالي', pLastY: 'العام الماضي', pSameY: 'نفس الأيام من', pYearB: 'عام', pMonthBefore: 'الشهر الذي قبله',
    pDayBefore: 'اليوم السابق', pPrevWeek: 'الـ7 أيام قبلها', pPrevMonth: 'نفس الأيام من الشهر الماضي',
    cSent: 'إجمالي طلبات التحصيل', cDep: 'أُودع في البنك', cRem: 'المتبقي', cBanked: 'نسبة الإيداع', cWhere: 'أين المتبقي الآن',
    cDeputy: 'بانتظار اعتماد النائب', cPend: 'بانتظار استلام المحصل', cHeld: 'مع المحصلين (لم يُودع)', cMoving: 'بين محصلين', cReturned: 'أُعيد للتصحيح', cDisputed: 'عليه خلاف',
    cShort: 'عجز عند الاستلام', cByCol: 'المتبقي حسب المحصل', cByBranch: 'الأعلى متبقياً حسب الفرع', cAllOpen: 'كل النقد غير المودَع في البنك حتى الآن', cNone: 'لا طلبات تحصيل في {period}.', cReq: 'طلب',
    xAmounts: 'المبالغ', xQty: 'الكميات', xBranches: 'الفروع', xNow: 'الحالية', xBefore: 'السابقة', xNew: 'جديد', xNone: 'لا مبيعات في الفترتين.', xVs: 'مقابل',
    place: 'النطاق', placeHint: '💡 حدّد مدينة أو فرعاً: «مبيعات الرياض»، «مقارنة فرع النسيم»، «تحصيل جدة». وللفترة: «مقارنة أسبوع»، «مقارنة شهر».' },
  en: { btn: { collect: 'Collection report', compare: 'Comparison report', monthly: 'Monthly and growth', mtd: 'Month to date', lastm: 'Last month sales' },
    menu: { mtd: 'From the 1st to yesterday, against the same days last month', lastm: 'The whole of last month, against the month before', collect: 'Sent for collection, banked, remaining, and who holds it', compare: 'Amounts and quantities against the period before', monthly: 'Sales month by month, last 12 months, with the change' },
    mH: 'Sales month by month', mShare: 'of total', mNet: 'Net cash', mBanked: 'Banked', mNotBanked: 'Not banked yet', mGrowth: 'Growth', mAvgGrowth: 'Average monthly growth', mSpan: 'last {n} months', mSpanFew: 'last {n} months', mToDate: 'to {day}', mSameDays: 'vs the same days last month', mTotal: 'Period total', mBest: 'Best month', mAvg: 'Average full month', mNone: 'No sales in these months.', mHint: '💡 For another number of months: "monthly sales 6".',
    colH: 'Collection report', cmpH: 'Comparison report', pYday: 'yesterday', pToday: 'today', pWeek: 'last 7 days', pMonth: 'this month to yesterday', pMonthNow: 'this month so far', pLastM: 'last month', pYear: 'This year', pLastY: 'Last year', pSameY: 'the same days of', pYearB: 'the year', pMonthBefore: 'the month before',
    pDayBefore: 'the day before', pPrevWeek: 'the 7 days before', pPrevMonth: 'the same days last month',
    cSent: 'Collection requests, total', cDep: 'Banked', cRem: 'Remaining', cBanked: 'Banked share', cWhere: 'Where the remainder is now',
    cDeputy: 'Waiting for the deputy', cPend: 'Waiting for the collector', cHeld: 'With collectors (not banked)', cMoving: 'Between collectors', cReturned: 'Returned to fix', cDisputed: 'Disputed',
    cShort: 'Short on receipt', cByCol: 'Remaining by collector', cByBranch: 'Branches with the most remaining', cAllOpen: 'All cash not yet banked, to date', cNone: 'No collection requests {period}.', cReq: 'req.',
    xAmounts: 'Amounts', xQty: 'Quantities', xBranches: 'Branches', xNow: 'now', xBefore: 'before', xNew: 'new', xNone: 'No sales in either period.', xVs: 'vs',
    place: 'Scope', placeHint: '💡 Name a city or a branch: "sales Riyadh", "compare branch Al Naseem", "collection Jeddah". For the period: "compare week", "compare month".' },
  ur: { btn: { collect: 'وصولی رپورٹ', compare: 'موازنہ رپورٹ', monthly: 'ماہانہ و ترقی', mtd: 'اس مہینے کی فروخت', lastm: 'پچھلے مہینے کی فروخت' },
    menu: { mtd: 'مہینے کی پہلی سے کل تک، پچھلے مہینے کے انہی دنوں کے مقابلے میں', lastm: 'پورا پچھلا مہینہ، اس سے پہلے والے مہینے کے مقابلے میں', collect: 'وصولی کے لیے بھیجی، جمع، باقی، اور کس کے پاس', compare: 'رقم اور مقدار پچھلی مدت کے مقابلے میں', monthly: 'ہر مہینے کی فروخت، پچھلے 12 مہینے، تبدیلی کے ساتھ' },
    mH: 'مہینہ وار فروخت', mShare: 'کل کا حصہ', mNet: 'خالص نقد', mBanked: 'بینک میں جمع', mNotBanked: 'ابھی جمع نہیں', mGrowth: 'ترقی', mAvgGrowth: 'اوسط ماہانہ ترقی', mSpan: 'پچھلے {n} مہینے', mSpanFew: 'پچھلے {n} مہینے', mToDate: '{day} تک', mSameDays: 'پچھلے مہینے کے انہی دنوں کے مقابلے', mTotal: 'مدت کا کل', mBest: 'بہترین مہینہ', mAvg: 'مکمل مہینے کا اوسط', mNone: 'ان مہینوں میں فروخت نہیں۔', mHint: '💡 دوسری تعداد کے مہینوں کے لیے: «ماہانہ فروخت 6»۔',
    colH: 'وصولی رپورٹ', cmpH: 'موازنہ رپورٹ', pYday: 'کل', pToday: 'آج', pWeek: 'پچھلے 7 دن', pMonth: 'اس مہینے کل تک', pMonthNow: 'اس مہینے اب تک', pLastM: 'پچھلا مہینہ', pYear: 'موجودہ سال', pLastY: 'پچھلا سال', pSameY: 'انہی دنوں کا', pYearB: 'سال', pMonthBefore: 'اس سے پہلے کا مہینہ',
    pDayBefore: 'اس سے پچھلا دن', pPrevWeek: 'اس سے پہلے کے 7 دن', pPrevMonth: 'پچھلے مہینے کے یہی دن',
    cSent: 'وصولی کی درخواستیں، کل', cDep: 'بینک میں جمع', cRem: 'باقی', cBanked: 'جمع کا تناسب', cWhere: 'باقی اب کہاں ہے',
    cDeputy: 'نائب کی منظوری کا انتظار', cPend: 'کلیکٹر کی وصولی کا انتظار', cHeld: 'کلیکٹرز کے پاس (جمع نہیں)', cMoving: 'کلیکٹرز کے درمیان', cReturned: 'درستی کے لیے واپس', cDisputed: 'تنازعہ',
    cShort: 'وصولی پر کمی', cByCol: 'کلیکٹر کے حساب سے باقی', cByBranch: 'سب سے زیادہ باقی والی برانچیں', cAllOpen: 'اب تک بینک میں جمع نہ ہونے والی کل نقدی', cNone: '{period} وصولی کی کوئی درخواست نہیں۔', cReq: 'درخواست',
    xAmounts: 'رقم', xQty: 'مقدار', xBranches: 'برانچیں', xNow: 'موجودہ', xBefore: 'پچھلی', xNew: 'نیا', xNone: 'دونوں مدتوں میں فروخت نہیں۔', xVs: 'بمقابلہ',
    place: 'دائرہ', placeHint: '💡 شہر یا برانچ لکھیں: «فروخت ریاض»، «موازنہ برانچ النسیم»، «وصولی جدہ»۔ مدت کے لیے: «موازنہ ہفتہ»، «موازنہ مہینہ»۔' }
};
(function () {
  Object.keys(WA_X_).forEach(function (lg) {
    var T = WA_T_[lg], X = WA_X_[lg];
    Object.keys(X).forEach(function (k) {
      if (k === 'btn' || k === 'menu') Object.keys(X[k]).forEach(function (j) { T[k][j] = X[k][j]; });
      else T[k] = X[k];
    });
  });
})();

// The full report's words (the owner, 2026-12-08: "full page report with all dashboards and charts")
var WA_F_ = {
  ar: { btn: 'التقرير الكامل', menu: 'صورة واحدة فيها كل الأرقام والرسوم البيانية', fH: 'التقرير الكامل', fEq: 'معادلة نقدية أمس', fEqT: 'معادلة نقدية اليوم', fEqP: 'معادلة النقدية', fTrend: 'المبيعات آخر 30 يوماً',
    fMonths: 'المبيعات شهراً بشهر', fTop: 'الفروع الأعلى مبيعاً أمس', fProd: 'الأصناف الأكثر بيعاً أمس (وحدات)', fCol: 'التحصيل أمس', fColBy: 'النقد غير المودَع حسب المحصل',
    fBrRem: 'النقد غير المودَع حسب الفرع', fPend: 'ما ينتظرك', fNoPend: 'لا شيء ينتظرك الآن', fAvg: 'متوسط اليوم', fTotal: 'الإجمالي', fBest: 'أعلى شهر',
    fCap: '🖼️ افتح الصورة لترى التقرير كاملاً.', fNoPic: 'تعذّر إرسال الصورة الآن، وهذا ملخصها:', fAsOf: 'حتى الساعة {time} بتوقيت الرياض', fHeld: 'معك الآن', fBranches: 'الفروع التي أدخلت أمس',
    fMiss: 'بلا إدخال', fPartial: 'الشهر الحالي حتى أمس', fNone: 'لا بيانات لعرضها.',
    fPer: 'ملخص الأسبوع والشهر والربع الماضي', fPerN: 'كل فترة مقارنة بالفترة التي قبلها', fLW: 'الأسبوع الماضي', fLM: 'الشهر الماضي', fLQ: 'الربع الماضي',
    fPrevP: 'الفترة السابقة', fDaily: 'متوسط اليوم', fUnits: 'الوحدات المباعة', fBestBr: 'أعلى فرع', fNet: 'صافي النقد', fNoPrev: 'لا مقارنة' },
  en: { btn: 'Full report', menu: 'One picture with every figure and chart', fH: 'Full report', fEq: 'Yesterday\'s cash equation', fEqT: 'Today\'s cash equation', fEqP: 'Cash equation', fTrend: 'Sales, last 30 days',
    fMonths: 'Sales month by month', fTop: 'Top branches yesterday', fProd: 'Top products yesterday (units)', fCol: 'Collections yesterday', fColBy: 'Cash not banked, by collector',
    fBrRem: 'Cash not banked, by branch', fPend: 'Waiting on you', fNoPend: 'Nothing is waiting on you', fAvg: 'Daily average', fTotal: 'Total', fBest: 'Best month',
    fCap: '🖼️ Open the picture to see the full report.', fNoPic: 'The picture could not be sent just now. Its summary:', fAsOf: 'As of {time}, Riyadh time', fHeld: 'With you now', fBranches: 'Branches that entered yesterday',
    fMiss: 'did not enter', fPartial: 'This month to yesterday', fNone: 'Nothing to show.',
    fPer: 'Last week, last month and last quarter', fPerN: 'Each period against the one before it', fLW: 'Last week', fLM: 'Last month', fLQ: 'Last quarter',
    fPrevP: 'Period before', fDaily: 'Daily average', fUnits: 'Units sold', fBestBr: 'Top branch', fNet: 'Net cash', fNoPrev: 'No comparison' },
  ur: { btn: 'مکمل رپورٹ', menu: 'ایک تصویر میں تمام اعداد اور چارٹ', fH: 'مکمل رپورٹ', fEq: 'کل کی نقدی کا حساب', fEqT: 'آج کی نقدی کا حساب', fEqP: 'نقدی کا حساب', fTrend: 'پچھلے 30 دن کی فروخت',
    fMonths: 'مہینہ وار فروخت', fTop: 'کل سب سے زیادہ فروخت والی برانچیں', fProd: 'کل سب سے زیادہ بکنے والی اشیاء (یونٹ)', fCol: 'کل کی وصولی', fColBy: 'بینک میں جمع نہ ہونے والی نقدی، کلیکٹر کے حساب سے',
    fBrRem: 'بینک میں جمع نہ ہونے والی نقدی، برانچ کے حساب سے', fPend: 'آپ کے منتظر', fNoPend: 'ابھی آپ کا کچھ منتظر نہیں', fAvg: 'روزانہ اوسط', fTotal: 'کل', fBest: 'بہترین مہینہ',
    fCap: '🖼️ مکمل رپورٹ دیکھنے کے لیے تصویر کھولیں۔', fNoPic: 'ابھی تصویر نہیں بھیجی جا سکی۔ اس کا خلاصہ:', fAsOf: 'ریاض کے وقت {time} تک', fHeld: 'ابھی آپ کے پاس', fBranches: 'کل اندراج کرنے والی برانچیں',
    fMiss: 'اندراج نہیں', fPartial: 'اس مہینے کل تک', fNone: 'دکھانے کو کچھ نہیں۔',
    fPer: 'پچھلا ہفتہ، پچھلا مہینہ اور پچھلی سہ ماہی', fPerN: 'ہر مدت اپنی پچھلی مدت کے مقابلے میں', fLW: 'پچھلا ہفتہ', fLM: 'پچھلا مہینہ', fLQ: 'پچھلی سہ ماہی',
    fPrevP: 'پچھلی مدت', fDaily: 'روزانہ اوسط', fUnits: 'فروخت شدہ یونٹ', fBestBr: 'سب سے آگے برانچ', fNet: 'خالص نقدی', fNoPrev: 'موازنہ نہیں' }
};
(function () {
  Object.keys(WA_F_).forEach(function (lg) {
    var T = WA_T_[lg], X = WA_F_[lg];
    T.btn.full = X.btn; T.menu.full = X.menu;
    Object.keys(X).forEach(function (k) { if (k !== 'btn' && k !== 'menu') T[k] = X[k]; });
  });
})();

// What the person asked, from a digit or a few words in any of the three languages.
function waIntent_(text) {
  var s = String(text || '').replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
    .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
    .replace(/[ً-ْـ]/g, '').toLowerCase().trim();
  if (/^[1-9]$/.test(s)) return WA_MENU_ALL_[Number(s) - 1];
  // opting out and back in: the whole message is the word, so a sentence never switches it by accident
  if (/^(stop|unsubscribe|ايقاف|إيقاف|توقف|الغاء|إلغاء|بند کریں|بند)$/.test(s)) return 'stop';
  if (/^(start|subscribe|تشغيل|تفعيل|ابدأ|اشتراك|شروع|چالو)$/.test(s)) return 'start';
  // the whole report as one picture (the owner, 2026-12-08): asked for by name or by asking for a picture
  if (/full report|full page|whole report|all report|dashboard|picture|image|photo|\bpng\b|screenshot|التقرير الكامل|تقرير كامل|كامل التقرير|التقرير كامل|التقرير الشامل|تقرير شامل|رسوم بيانية|الرسوم البيانية|رسم بياني|ملخص الأسبوع|ملخص الاسبوع|ملخص الربع|الربع الماضي|صورة|صوره|لوحة|داشبورد|مکمل رپورٹ|پوری رپورٹ|تصویر|فوٹو|ڈیش بورڈ/.test(s)) return 'full';
  if (/compar|versus|\bvs\b|مقارن|قارن|موازنہ|مقابلہ/.test(s)) return 'compare';
  if (/collection|collect|تحصيل|التحصيل|محصل|وصولی|کلیکٹر/.test(s)) return 'collect';
  if (/last month|previous month|الشهر الماضي|الشهر السابق|پچھلے مہینے|پچھلا مہینہ/.test(s) && !/this month|هذا الشهر|اس مہینے/.test(s)) return 'lastm';
  if (/\bmtd\b|month to date|this month|هذا الشهر|الشهر الحالي|منذ بداية الشهر|من اول الشهر|من أول الشهر|اس مہینے/.test(s)) return 'mtd';
  if (/monthly|month by month|by month|months|شهري|شهرية|شهر بشهر|شهرا بشهر|الأشهر|الاشهر|الشهور|ماہانہ|مہینہ وار|مہینے وار/.test(s)) return 'monthly';
  if (/report|summary|تقرير|ملخص|رپورٹ|خلاصہ/.test(s)) return 'report';
  if (/yesterday|أمس|امس|البارح|کل کی|گزشتہ/.test(s)) return 'yday';
  if (/sales|sale|مبيع|بيع|فروخت/.test(s)) return 'today';
  if (/pending|wait|todo|task|ينتظر|انتظار|مطلوب|مهام|معلق|باقی|زیر التوا/.test(s)) return 'pending';
  if (/cash|money|balance|held|deposit|نقد|رصيد|فلوس|مبلغ|ايداع|إيداع|نقدی|رقم|بیلنس/.test(s)) return 'cash';
  return 'help';
}

function waMoney_(n) { return nmMoney_(Number(n || 0)); }
function waSgn_(n) { return (Number(n) < -0.004 ? '-' : '') + waMoney_(n); }   // for a net, which can fall below zero: nmMoney_ drops the sign
function waToRec_(n) { return blindReceipt_() ? '—' : waMoney_(n); }   // the receiver counts it unseen (blindReceipt)
// one day's sales as this user may read them, or null (a role without sales reports)
function waSalesDay_(user, day, place) { return waSalesRange_(user, day, day, place); }
function waSalesRange_(user, from, to, place) {
  var q = { dateFrom: from, dateTo: to };
  if (place && place.city) q.city = place.city;
  if (place && place.locationId) q.locationId = place.locationId;
  if (place && place.clusterId) q.clusterId = place.clusterId;
  var rep = actionSalesReport_(q, user);
  if (!rep || !rep.ok) return null;
  var tot = function (x) { return Number(x.storeCash || 0) + Number(x.carCash || 0) + Number(x.posCash || 0); };
  var tt = rep.totals || {}, cash = tot(tt), pos = Number(tt.posSales || 0), n = function (k) { return Number(tt[k] || 0); };
  // the cash-owed equation, line by line, exactly as computeNet_ builds it (the owner, 2026-12-08: الموازنات
  // are the network/card deposits, so card sales and the موازنات banked at the source are one line)
  var dep = pos + n('directDeposit');
  var less = [['credit', n('creditSales')], ['transfers', n('bankTransfers')],
    ['expenses', n('expenses')], ['discounts', n('discounts')], ['delivery', n('deliveryFee') - n('vatOnDelivery')],
    ['creditCom', n('creditCommissions')], ['channelCom', n('channelCommissions')], ['creditDelUnpaid', n('creditDeliveryUnpaid')]];
  var plus = [['other', n('otherCash')], ['creditDel', n('creditDeliveryFees')], ['channelDel', n('channelDeliveryFees')]];
  var lessT = less.reduce(function (s, x) { return s + x[1]; }, 0), plusT = plus.reduce(function (s, x) { return s + x[1]; }, 0);
  // sales + additions = full total; - deductions = net to collect; - the موازنات = the cash left (= netCashOwed)
  var products = (rep.byProduct || []).filter(function (p) { return p.productId && Number(p.units || 0) > 0; })
    .map(function (p) { return { name: waTrName_(p.name || '', userLang_(user)), units: Number(p.units), amount: Number(p.total || 0) }; })
    .sort(function (a, b) { return b.units - a.units; });
  return { rep: rep, products: products, gross: cash + pos, cash: cash, pos: pos, credit: n('creditSales'), net: n('netCashOwed'), less: less, plus: plus, dep: dep,
    lessT: lessT, plusT: plusT, full: cash + pos + plusT, toCollect: n('netCashOwed') + dep,
    branches: (rep.byLocation || []).map(function (r) { var x = r.totals || {}; return { name: r.name || '', city: r.city || '', v: tot(x) + Number(x.posSales || 0) }; })
      .sort(function (a, b) { return b.v - a.v; }) };
}
// The ledger's own words (ar/en/ur), kept apart from waT_ so the long string lines stay readable
var WA_LG_ = {
  ar: { s1: 'أولاً: المبيعات', s2: 'ثانياً: الخصومات', s3: 'ثالثاً: الإيداعات', qtyH: 'الكميات المباعة', qtyT: 'إجمالي الكميات', unit: 'وحدة', none: 'لا يوجد', fullT: 'إجمالي المبيعات كاملة', toCollect: 'صافي المطلوب تحصيله', cashLeft: 'الكاش المتبقي', otherLess: 'خصومات أخرى', todayH: 'اليوم حتى الآن', amounts: 'المبالغ بالريال', less: 'الخصومات', plus: 'الإضافات', lessT: 'إجمالي الخصومات', plusT: 'إجمالي الإضافات', branches: 'الفروع', entered: 'أدخلت', top: 'الأعلى مبيعاً',
    dep: 'مبيعات الشبكة (تودع مباشرة في البنك)', credit: 'مبيعات آجلة', transfers: 'تحويلات بنكية', expenses: 'مصروفات', discounts: 'خصومات للعملاء', delivery: 'رسوم توصيل (بعد الضريبة)',
    creditCom: 'عمولات عملاء الآجل', channelCom: 'عمولات القنوات', creditDelUnpaid: 'توصيل الآجل غير المحصّل', other: 'تحصيلات أخرى', creditDel: 'رسوم توصيل الآجل', channelDel: 'رسوم توصيل القنوات' },
  en: { s1: 'Step 1: Sales', s2: 'Step 2: Deductions', s3: 'Step 3: Deposits', qtyH: 'Quantities sold', qtyT: 'Total quantity', unit: 'units', none: 'None', fullT: 'Total sales in full', toCollect: 'Net to collect', cashLeft: 'Cash remaining', otherLess: 'Other deductions', todayH: 'Today so far', amounts: 'Amounts in SAR', less: 'Deductions', plus: 'Additions', lessT: 'Total deductions', plusT: 'Total additions', branches: 'Branches', entered: 'entered', top: 'Top branches',
    dep: 'POS sales (deposited straight to the bank)', credit: 'Credit sales', transfers: 'Bank transfers', expenses: 'Expenses', discounts: 'Customer discounts', delivery: 'Delivery fees (net of VAT)',
    creditCom: 'Credit customer commissions', channelCom: 'Channel commissions', creditDelUnpaid: 'Credit delivery not collected', other: 'Other collections', creditDel: 'Credit delivery fees', channelDel: 'Channel delivery fees' },
  ur: { s1: 'پہلا: فروخت', s2: 'دوسرا: کٹوتیاں', s3: 'تیسرا: جمع', qtyH: 'فروخت شدہ مقدار', qtyT: 'کل مقدار', unit: 'یونٹ', none: 'کوئی نہیں', fullT: 'مکمل کل فروخت', toCollect: 'خالص قابل وصول', cashLeft: 'باقی نقدی', otherLess: 'دیگر کٹوتیاں', todayH: 'آج اب تک', amounts: 'رقم ریال میں', less: 'کٹوتیاں', plus: 'اضافے', lessT: 'کل کٹوتیاں', plusT: 'کل اضافے', branches: 'برانچیں', entered: 'نے اندراج کیا', top: 'سب سے زیادہ فروخت',
    dep: 'کارڈ (POS) فروخت (سیدھا بینک میں جمع)', credit: 'ادھار فروخت', transfers: 'بینک ٹرانسفر', expenses: 'اخراجات', discounts: 'گاہکوں کی رعایت', delivery: 'ڈیلیوری فیس (VAT کے بعد)',
    creditCom: 'ادھار گاہکوں کا کمیشن', channelCom: 'چینل کمیشن', creditDelUnpaid: 'ادھار ڈیلیوری وصول نہیں', other: 'دیگر وصولیاں', creditDel: 'ادھار ڈیلیوری فیس', channelDel: 'چینل ڈیلیوری فیس' }
};
// The sales report as WhatsApp reads best: bold headings, one figure per line, a blank line between blocks
// A master-data name in the reader's language (the translations sheet, keyed by the name as typed)
function waTrName_(name, lang) {
  try {
    var k = String(name || '').trim(); if (!k) return k;
    var rows = readSheet(SHEETS.TRANSLATIONS);
    for (var i = 0; i < rows.length; i++) if (rows[i] && String(rows[i].src || '').trim() === k) return String(rows[i][lang] || '').trim() || k;
  } catch (e) {}
  return name;
}
function waLedgerLines_(sd, T, lang, head, chg, branchLine) {
  var G = WA_LG_[lang] || WA_LG_.en, m = waMoney_, out = [];
  var rows = function (list) { return list.filter(function (x) { return Math.abs(x[1]) > 0.004; }); };
  out.push('*' + head + '*', '_' + G.amounts + '_');
  var less = rows(sd.less), plus = rows(sd.plus), LINE = '━━━━━━━━━━━━━━';
  // a result: its name, then its figure on a line of its own, bold
  var result = function (icon, label, v, sar) { out.push('', icon + ' *' + label + '*', '      *' + m(v) + (sar ? ' ' + T.sar : '') + '*'); };
  var item = function (x) { out.push('      ▫️ ' + G[x[0]] + ':  ' + m(x[1])); };
  // 1. sales, then each addition, to the full total
  out.push('', LINE, '*' + G.s1 + '*', LINE, '', '💰 ' + T.gross + ':  *' + m(sd.gross) + '*' + (chg ? '\n      _' + chg + '_' : ''));
  if (plus.length) { out.push('', '➕ ' + G.plus + ':'); plus.forEach(item); result('🧾', G.fullT, sd.full); }
  // 2. the deductions, to the net to collect
  out.push('', LINE, '*' + G.s2 + '*', LINE, '');
  if (less.length) { out.push('➖ ' + G.less + ':'); less.forEach(item); out.push('', '*' + G.lessT + ':  ' + m(sd.lessT) + '*'); }
  else out.push('➖ ' + G.less + ':  ' + G.none);
  result('📥', G.toCollect, sd.toCollect);
  // 3. the موازنات already banked, to the cash left
  out.push('', LINE, '*' + G.s3 + '*', LINE, '', '🏦 *' + G.dep + ':* ' + m(sd.dep));
  result('✅', G.cashLeft, sd.net, true);
  // the units sold, below the money
  if (sd.products && sd.products.length) {
    out.push('', LINE, '📦 *' + G.qtyH + '*', LINE, '');
    sd.products.forEach(function (p) { out.push('▫️ ' + p.name + ':  *' + waQty_(p.units) + '*'); });
    out.push('', '*' + G.qtyT + ':  ' + waQty_(sd.products.reduce(function (t, p) { return t + p.units; }, 0)) + ' ' + G.unit + '*');
  }
  out.push('', LINE);
  if (branchLine) out.push('', '🏪 *' + G.branches + ':* ' + branchLine);
  if (sd.branches.length > 1) {
    out.push('', '🏆 *' + G.top + '*');
    sd.branches.slice(0, 5).forEach(function (r, i) { out.push((i + 1) + '. ' + r.name + ' — ' + m(r.v)); });
  }
  return out;
}
function waQty_(v) { v = Math.round(Number(v || 0) * 100) / 100; return v.toLocaleString('en-US', { maximumFractionDigits: 2 }); }
// The picture card's equation, top to bottom: sales (+ additions = full total) - deductions = net to collect
// - the موازنات = cash remaining. [op, label, value]; op '' for the first line.
function waEqRows_(sd, G, T) {
  var m = waMoney_, r = [['', T.gross, m(sd.gross)]];
  if (sd.plusT > 0.004) r.push(['+', G.plusT, m(sd.plusT)], ['=', G.fullT, m(sd.full)]);
  r.push(['-', G.lessT, m(sd.lessT)], ['=', G.toCollect, waSgn_(sd.toCollect)], ['-', G.dep, m(sd.dep)], ['=', G.cashLeft, waSgn_(sd.net)]);
  return r;
}
// The city or branch a message names ("مبيعات الرياض", "sales branch Al Naseem"), matched on the name as typed
// and its English and Urdu; the longest name wins, a branch on a tie when the text says branch. Nothing named:
// null. The report scopes it anyway, so naming another area's branch only gives an empty answer.
function waPlace_(user, text) {
  var raw = String(text || '');
  // "#loc:<id>", or "#loc:<id> | week": the period after the bar is waPeriod_'s
  var byId = /^\s*#(city|loc|area):([^|]+?)\s*(?:\|.*)?$/.exec(raw);
  if (/^\s*\|/.test(raw)) return null;
  if (byId) {
    if (byId[1] === 'area') { var ar = readSheetRO_(SHEETS.CLUSTERS).filter(function (a) { return a && a.id === byId[2]; })[0]; return ar ? { city: null, locationId: null, clusterId: ar.id, name: waTrName_(ar.name, userLang_(user)) } : null; }
    if (byId[1] === 'city') return { city: byId[2], locationId: null, clusterId: null, name: waTrName_(byId[2], userLang_(user)) };
    var hit = readSheetRO_(SHEETS.LOCATIONS).filter(function (l) { return l && l.id === byId[2]; })[0];
    return hit ? { city: null, locationId: hit.id, clusterId: null, name: waTrName_(hit.name, userLang_(user)) } : null;
  }
  if (!raw || /^\s*[0-9٠-٩۰-۹]+\s*$/.test(raw)) return null;
  // each word loses the Arabic article and its joined prepositions ("بالرياض", "للنسيم", "والخبر" = "رياض",
  // "نسيم", "خبر"), and a record's name loses the words branch/area/city ("فرع النسيم" is found by "النسيم")
  var bare = function (w) { return w.length > 4 ? w.replace(/^(?:و|ف)?(?:بال|لل|كال|ال)/, '') : w; };
  var norm = function (x) {
    return ' ' + String(normalizeName_(x) || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').map(bare).join(' ') + ' ';
  };
  var TYPE_W_ = / (?:فرع|منطقه|منطقة|مدينه|مدينة|branch|area|region|city|برانچ|علاقہ|شہر) /g;
  var t = norm(raw), tr = Object.create(null), best = null;
  try { readSheetRO_(SHEETS.TRANSLATIONS).forEach(function (r) { if (r && r.src) tr[String(r.src).trim()] = r; }); } catch (e) {}
  var names = function (n) { var r = tr[String(n || '').trim()], a = [n]; if (r) ['ar', 'en', 'ur'].forEach(function (k) { if (r[k]) a.push(r[k]); }); return a; };
  var wantBranch = /فرع|branch|برانچ/i.test(raw), wantArea = /منطق|area|region|علاقہ/i.test(raw);
  var rank = function (c) { return c.locationId ? (wantBranch ? 2 : 0) : c.clusterId ? (wantArea ? 2 : 0) : 1; };
  var consider = function (cand, n) {
    [norm(n), norm(n).replace(TYPE_W_, ' ')].forEach(function (v) {
      var k = v.trim(); if (k.length < 3) return;
      var hit = t.indexOf(' ' + k + ' ') >= 0 || (k.length >= 5 && t.indexOf(k) >= 0);
      if (!hit) return;
      var better = !best || k.length > best.len || (k.length === best.len && rank(cand) > rank(best));
      if (better) best = { len: k.length, city: cand.city || null, locationId: cand.locationId || null, clusterId: cand.clusterId || null, name: cand.name };
    });
  };
  var cities = Object.create(null);
  readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) {
    if (!l || !l.id) return;
    names(l.name).forEach(function (n) { consider({ locationId: l.id, name: l.name }, n); });
    if (l.city) cities[l.city] = 1;
  });
  Object.keys(cities).forEach(function (c) { names(c).forEach(function (n) { consider({ city: c, name: c }, n); }); });
  try {
    readSheetRO_(SHEETS.CLUSTERS).forEach(function (a) {
      if (a && a.id && a.name) names(a.name).forEach(function (n) { consider({ clusterId: a.id, name: a.name }, n); });
    });
  } catch (eA) {}
  return best ? { city: best.city, locationId: best.locationId, clusterId: best.clusterId, name: waTrName_(best.name, userLang_(user)) } : null;
}
function waAddDays_(day, n) { var d = new Date(String(day) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
// The period a message asks for, and the one it is compared with: a day (yesterday by default, or today so far),
// the last 7 days, or this month to yesterday against the same days of the month before
// This year and last year (2027-01-01, the owner), asked by the newspaper's own words "#ytd" and "#lasty" only. The period
// starts where the records start, so the dates shown are the dates counted. It is set against the year before only when
// the records cover all of that span; otherwise against a day before the records, which reads as no comparison.
function waYearPeriod_(last, T) {
  var today = todayRiyadh_(), y = yesterdayRiyadh_(), yr = Number(today.slice(0, 4)) - (last ? 1 : 0), first = '';
  readSheetRO_(SHEETS.ENTRIES).forEach(function (e) { var d = e && !e.voided ? String(e.date || '').slice(0, 10) : ''; if (d && (!first || d < first)) first = d; });
  var from = yr + '-01-01', to = last ? yr + '-12-31' : y < from ? today : y, pFrom = (yr - 1) + '-01-01', pTo = (yr - 1) + to.slice(4);
  if (pTo.slice(5) === '02-29') pTo = pTo.slice(0, 5) + '02-28';
  if (!first || first > pFrom) pFrom = pTo = first ? waAddDays_(first, -1) : pFrom;
  if (first > from && first <= to) from = first;
  return { from: from, to: to, pFrom: pFrom, pTo: pTo, year: yr, label: (last ? T.pLastY : T.pYear) + ' ' + yr, pLabel: last ? T.pYearB + ' ' + (yr - 1) : T.pSameY + ' ' + (yr - 1) };
}
function waPeriod_(text, T) {
  var yrT = /#(ytd|lasty)\b/.exec(String(text || '')); if (yrT) return waYearPeriod_(yrT[1] === 'lasty', T);
  var s = String(text || '').toLowerCase(), y = yesterdayRiyadh_(), today = todayRiyadh_();
  if (/week|أسبوع|اسبوع|اسبوعي|ہفتہ|ہفتے/.test(s)) {
    var f = waAddDays_(y, -6);
    return { from: f, to: y, pFrom: waAddDays_(f, -7), pTo: waAddDays_(y, -7), label: T.pWeek, pLabel: T.pPrevWeek };
  }
  if (/last month|previous month|lastm|الشهر الماضي|الشهر السابق|الشهر اللي فات|پچھلے مہینے|پچھلا مہینہ/.test(s) && !/this month|هذا الشهر|الشهر الحالي|اس مہینے/.test(s)) {
    var lf = new Date(today.slice(0, 8) + '01T12:00:00Z'); lf.setUTCMonth(lf.getUTCMonth() - 1);
    var lFrom = lf.toISOString().slice(0, 10), lTo = new Date(Date.UTC(lf.getUTCFullYear(), lf.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    var bf = new Date(lFrom + 'T12:00:00Z'); bf.setUTCMonth(bf.getUTCMonth() - 1);
    var bFrom = bf.toISOString().slice(0, 10), bTo = new Date(Date.UTC(bf.getUTCFullYear(), bf.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    return { from: lFrom, to: lTo, pFrom: bFrom, pTo: bTo, label: T.pLastM, pLabel: T.pMonthBefore };
  }
  if (/month|شهر|مہینہ|مہینے/.test(s)) {
    // on the 1st "this month" is the new month, so far: to yesterday would be the whole month before (2027-01-01, the owner)
    var day1 = today.slice(8) === '01'; if (day1) y = today;
    var mf = y.slice(0, 8) + '01', dd = Number(y.slice(8, 10)), pm = new Date(mf + 'T12:00:00Z');
    pm.setUTCMonth(pm.getUTCMonth() - 1);
    var pmf = pm.toISOString().slice(0, 10), pmEnd = new Date(Date.UTC(pm.getUTCFullYear(), pm.getUTCMonth() + 1, 0)).getUTCDate();
    var pmt = pmf.slice(0, 8) + ('0' + Math.min(dd, pmEnd)).slice(-2);
    return { from: mf, to: y, pFrom: pmf, pTo: pmt, label: day1 ? T.pMonthNow : T.pMonth, pLabel: T.pPrevMonth };
  }
  if (/today|اليوم|آج/.test(s)) return { from: today, to: today, pFrom: y, pTo: y, label: T.pToday, pLabel: T.pYday };
  return { from: y, to: y, pFrom: waAddDays_(y, -1), pTo: waAddDays_(y, -1), label: T.pYday, pLabel: T.pDayBefore };
}
function waPeriodText_(p) { return p.label + ' (' + (p.from === p.to ? waDayShort_(p.from) : waDayShort_(p.from) + ' – ' + waDayShort_(p.to)) + ')'; }
function waPct_(now, before, T) {
  if (!(Math.abs(before) > 0.004)) return Math.abs(now) > 0.004 ? '🆕 ' + T.xNew : '—';
  var p = (now - before) / Math.abs(before) * 100;
  return (p > 0.05 ? '🟢 ▲ ' : p < -0.05 ? '🔴 ▼ ' : '⚪ ') + Math.abs(p).toFixed(1) + '%';
}
// The comparison: the money top to bottom, then every product's units, then the branches, each now against before
function waCompareLines_(user, T, lang, p, place) {
  var G = WA_LG_[lang] || WA_LG_.en, m = waMoney_, LINE = '━━━━━━━━━━━━━━', out = [];
  var a = waSalesRange_(user, p.from, p.to, place), b = waSalesRange_(user, p.pFrom, p.pTo, place);
  if (!a) return null;
  b = b || { gross: 0, full: 0, lessT: 0, toCollect: 0, dep: 0, net: 0, products: [], branches: [] };
  out.push('*📈 ' + T.cmpH + '*' + (place ? '  ·  📍 ' + place.name : ''));
  out.push('_' + waPeriodText_(p) + '  ' + T.xVs + '  ' + waPeriodText_({ label: p.pLabel, from: p.pFrom, to: p.pTo }) + '_');
  if (!(a.gross > 0.004) && !(b.gross > 0.004)) { out.push('', T.xNone); return { lines: out, a: a, b: b }; }
  var row = function (icon, label, x, y, sar) {
    out.push('', icon + ' *' + label + '*', '      ' + T.xNow + ':  *' + m(x) + (sar ? ' ' + T.sar : '') + '*', '      ' + T.xBefore + ':  ' + m(y), '      ' + waPct_(x, y, T));
  };
  out.push('', LINE, '*💵 ' + T.xAmounts + '*', LINE);
  row('💰', T.gross, a.gross, b.gross);
  if (a.plusT > 0.004 || b.plusT > 0.004) row('🧾', G.fullT, a.full, b.full);
  row('➖', G.lessT, a.lessT, b.lessT);
  row('📥', G.toCollect, a.toCollect, b.toCollect);
  row('🏦', G.dep, a.dep, b.dep);
  row('✅', G.cashLeft, a.net, b.net, true);
  // units per product, both periods' products together
  var units = Object.create(null), order = [];
  var add = function (list, k) { (list || []).forEach(function (x) { if (!units[x.name]) { units[x.name] = { now: 0, before: 0 }; order.push(x.name); } units[x.name][k] += x.units; }); };
  add(a.products, 'now'); add(b.products, 'before');
  if (order.length) {
    order.sort(function (x, y) { return units[y].now - units[x].now || units[y].before - units[x].before; });
    out.push('', LINE, '*📦 ' + T.xQty + '*', LINE);
    var tn = 0, tb = 0;
    order.forEach(function (n) {
      var u = units[n]; tn += u.now; tb += u.before;
      out.push('', '▫️ *' + n + '*', '      *' + waQty_(u.now) + '*  ' + T.xVs + '  ' + waQty_(u.before) + '   ' + waPct_(u.now, u.before, T));
    });
    out.push('', '*' + G.qtyT + ':  ' + waQty_(tn) + '*  ' + T.xVs + '  ' + waQty_(tb) + ' ' + G.unit + '   ' + waPct_(tn, tb, T));
  }
  // the branches, by sales now (not for one branch)
  if (!(place && place.locationId) && a.branches.length > 1) {
    var bb = Object.create(null); b.branches.forEach(function (r) { bb[r.name] = r.v; });
    out.push('', LINE, '*🏪 ' + T.xBranches + '*', LINE, '');
    a.branches.slice(0, 8).forEach(function (r, i) { out.push((i + 1) + '. ' + r.name + ':  *' + m(r.v) + '*  ' + waPct_(r.v, bb[r.name] || 0, T)); });
  }
  out.push('', LINE);
  return { lines: out, a: a, b: b };
}
// Sales month by month (the owner, 2026-12-08): the last n months (12 by default, 2 to 24 when the message
// names a number), the current month to yesterday. Each month is its own waSalesRange_, so every figure is
// the same ledger as the day reports; the month in progress is compared with the same days of the month before.
var WA_MONTHS_ = {
  ar: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  ur: ['جنوری', 'فروری', 'مارچ', 'اپریل', 'مئی', 'جون', 'جولائی', 'اگست', 'ستمبر', 'اکتوبر', 'نومبر', 'دسمبر']
};
function waMonthName_(ym, lang) { var a = WA_MONTHS_[lang] || WA_MONTHS_.en; return a[Number(String(ym).slice(5, 7)) - 1] + ' ' + String(ym).slice(0, 4); }
function waMonthsAsked_(text) {
  var s = String(text || '').replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); }).replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
  // a bare digit is the menu row (6), never a number of months
  if (/^\s*\d+\s*$/.test(s)) return 12;
  var mm = /(^|\D)(\d{1,2})(\D|$)/.exec(s), n = mm ? Number(mm[2]) : 12;
  return n >= 2 && n <= 24 ? n : 12;
}
// oldest first: {ym, from, to, partial, pFrom, pTo}; pFrom/pTo only on a month still in progress
function waMonthSpans_(n) {
  var y = yesterdayRiyadh_(), Y = Number(y.slice(0, 4)), M = Number(y.slice(5, 7)) - 1, out = [];
  for (var i = n - 1; i >= 0; i--) {
    var d = new Date(Date.UTC(Y, M - i, 1)), ym = d.toISOString().slice(0, 7);
    var last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    var sp = { ym: ym, from: ym + '-01', to: i === 0 ? y : last, partial: i === 0 && y !== last };
    if (sp.partial) {
      var pd = new Date(Date.UTC(Y, M - 1, 1)), pEnd = new Date(Date.UTC(pd.getUTCFullYear(), pd.getUTCMonth() + 1, 0)).getUTCDate();
      sp.pFrom = pd.toISOString().slice(0, 10); sp.pTo = sp.pFrom.slice(0, 8) + ('0' + Math.min(Number(y.slice(8, 10)), pEnd)).slice(-2);
    }
    out.push(sp);
  }
  return out;
}
// The monthly trend as a full dashboard (2026-12-16, the owner: "monthly trend also, all reports"): the months' key
// figures, the last full month against the one before, the daily average, where the money went, and every branch and
// product month by month
var WA_MX_ = {
  ar: { best: 'أفضل شهر', avgM: 'متوسط الشهر', avgD: 'متوسط اليوم', bankR: 'نسبة الإيداع', units: 'الوحدات', months: 'الأشهر', avgDay: 'متوسط المبيعات اليومي شهراً بشهر',
    br: 'الفروع شهراً بشهر', pr: 'الأصناف شهراً بشهر (وحدات)', mix: 'أين ذهبت الأموال شهراً بشهر', cash: 'النقد', card: 'الشبكة', credit: 'الآجل', net: 'صافي النقد', banked: 'المودع', left: 'غير مودع', tot: 'الإجمالي',
    sales: 'المبيعات', sellers: 'الفروع البائعة', share: 'نصيب الشبكة شهراً بشهر (٪)' },
  en: { best: 'Best month', avgM: 'Average month', avgD: 'Average day', bankR: 'Banked', units: 'Units', months: 'Months', avgDay: 'Average sales per day, month by month',
    br: 'Branches month by month', pr: 'Products month by month (units)', mix: 'Where the money went, month by month', cash: 'Cash', card: 'POS card', credit: 'Credit', net: 'Net cash', banked: 'Banked', left: 'Not banked', tot: 'Total',
    sales: 'Sales', sellers: 'Branches selling', share: 'POS card share, month by month (%)' },
  ur: { best: 'بہترین مہینہ', avgM: 'اوسط مہینہ', avgD: 'اوسط دن', bankR: 'جمع شدہ', units: 'یونٹ', months: 'مہینے', avgDay: 'ماہ بہ ماہ اوسط یومیہ فروخت',
    br: 'برانچیں ماہ بہ ماہ', pr: 'اشیاء ماہ بہ ماہ (یونٹ)', mix: 'رقم کہاں گئی، ماہ بہ ماہ', cash: 'نقد', card: 'کارڈ', credit: 'ادھار', net: 'خالص نقد', banked: 'جمع شدہ', left: 'جمع نہیں', tot: 'کل',
    sales: 'فروخت', sellers: 'فروخت کرنے والی برانچیں', share: 'کارڈ کا حصہ، ماہ بہ ماہ (%)' } };
function waMonthlyBlocks_(ml, T, lang) {
  var M = WA_MX_[lang] || WA_MX_.en, mn = WA_MONTHS_[lang] || WA_MONTHS_.en, m = waMoney_, R = function (n) { return Math.round(Number(n || 0)); };
  var rows = (ml && ml.rows || []).filter(function (r) { return r.sd; }); if (!rows.length) return [];
  var lab = function (r) { return mn[Number(r.s.ym.slice(5, 7)) - 1]; }, days = function (r) { return Math.max(1, waDays_(r.s.from, r.s.to)); };
  var cash = function (x) { return Math.max(0, x.gross - x.dep - x.credit); };
  var units = function (x) { return (x.products || []).reduce(function (t, y) { return t + Number(y.units || 0); }, 0); };
  var sellers = function (x) { return (x.branches || []).filter(function (y) { return y.v > 0.004; }).length; };
  var full = rows.filter(function (r) { return !r.s.partial; }), best = rows.slice().sort(function (a, b) { return b.gross - a.gross; })[0];
  var gT = rows.reduce(function (t, r) { return t + r.gross; }, 0), dT = rows.reduce(function (t, r) { return t + days(r); }, 0), nT = rows.reduce(function (t, r) { return t + r.net; }, 0);
  var bT = rows.reduce(function (t, r) { return t + r.banked; }, 0), uT = rows.reduce(function (t, r) { return t + r.units; }, 0);
  var B = [{ k: 'tiles', items: [[M.best, best ? m(best.gross) : '—', best ? waMonthName_(best.s.ym, lang) : '', 'up'], [M.avgM, m(gT / rows.length), rows.length + ' ' + M.months, ''],
    [M.avgD, m(gT / dT), '', ''], [M.bankR, nT > 0.004 ? Math.round(bT / nT * 100) + '%' : '—', m(bT), nT > 0.004 && bT / nT < 0.8 ? 'warn' : 'ok'], [M.units, waQty_(uT), '', '']] }];
  // the last full month against the one before it
  if (full.length >= 2) {
    var a = full[full.length - 1], b = full[full.length - 2], A = a.sd, P = b.sd, pb = Object.create(null);
    var V = WA_CMPV_[lang] || WA_CMPV_.en;
    B.push({ k: 'pairs', t: waMonthName_(a.s.ym, lang) + ' ↔ ' + waMonthName_(b.s.ym, lang), now: waMonthName_(a.s.ym, lang), before: waMonthName_(b.s.ym, lang),
      items: [[V.sales, R(A.gross), R(P.gross)], [M.cash, R(cash(A)), R(cash(P))], [V.card, R(A.dep), R(P.dep)], [V.credit, R(A.credit), R(P.credit)], [V.net, R(A.net), R(P.net)],
        [M.banked, R(a.banked), R(b.banked)], [V.units, R(units(A)), R(units(P))], [M.sellers, sellers(A), sellers(P)], [M.avgD, R(a.gross / days(a)), R(b.gross / days(b))]] });
    (P.products || []).forEach(function (x) { pb[x.name] = x.units; });
    if ((A.products || []).length) B.push({ k: 'pairs', t: waMonthName_(a.s.ym, lang) + ' ↔ ' + waMonthName_(b.s.ym, lang) + ' · ' + (WA_LG_[lang] || WA_LG_.en).qtyH, now: waMonthName_(a.s.ym, lang),
      before: waMonthName_(b.s.ym, lang), items: A.products.slice(0, 8).map(function (x) { return [x.name, R(x.units), R(pb[x.name] || 0)]; }) });
  }
  if (rows.length > 1) B.push({ k: 'cols', t: M.avgDay, n: M.avgD + '  ' + m(gT / dT), items: rows.map(function (r) { return [lab(r), R(r.gross / days(r)), r.s.partial ? 1 : 0, r.s.ym.slice(0, 4)]; }) });
  var hd = rows.map(function (r) { return [lab(r), r.s.ym.slice(2, 4)]; });
  var heat = function (t, keyRows) { return keyRows.length ? { k: 'heat', t: t, days: hd, rows: keyRows, tw: M.tot } : null; };
  B.push(heat(M.mix, [[M.cash, rows.map(function (r) { return R(cash(r.sd)); })], [M.card, rows.map(function (r) { return R(r.sd.dep); })], [M.credit, rows.map(function (r) { return R(r.sd.credit); })],
    [M.net, rows.map(function (r) { return R(r.net); })], [M.banked, rows.map(function (r) { return R(r.banked); })], [M.left, rows.map(function (r) { return R(r.left); })]]
    .filter(function (x) { return x[1].some(function (v) { return v > 0; }); }).map(function (x) { return [x[0], x[1], x[1].reduce(function (t, v) { return t + v; }, 0)]; })));
  if (rows.length > 1) B.push({ k: 'cols', t: M.share, items: rows.map(function (r) { return [lab(r), r.gross > 0.004 ? Math.round(r.sd.dep / r.gross * 100) : 0, r.s.partial ? 1 : 0, r.s.ym.slice(0, 4)]; }) });
  var grid = function (get) {
    var G = Object.create(null);
    rows.forEach(function (r, j) { get(r.sd).forEach(function (x) { if (!(x[1] > 0)) return; (G[x[0]] || (G[x[0]] = rows.map(function () { return 0; })))[j] += R(x[1]); }); });
    return Object.keys(G).map(function (k) { return [k, G[k], G[k].reduce(function (t, v) { return t + v; }, 0)]; }).sort(function (x, y) { return y[2] - x[2]; }).slice(0, 10);
  };
  B.push(heat(M.br, grid(function (x) { return (x.branches || []).map(function (y) { return [waTrName_(y.name, lang), y.v]; }); })));
  B.push(heat(M.pr, grid(function (x) { return (x.products || []).map(function (y) { return [y.name, y.units]; }); })));
  return B.filter(Boolean);
}
// a comparison of two periods, line by line, product by product and branch by branch (2026-12-16, the owner: all reports)
function waCompareBlocks_(cm, T, lang, pp) {
  var M = WA_MX_[lang] || WA_MX_.en, V = WA_CMPV_[lang] || WA_CMPV_.en, R = function (n) { return Math.round(Number(n || 0)); };
  var A = cm.a, P = cm.b, now = pp.label || T.xNow, bef = pp.pLabel || T.xBefore, t0 = now + ' ↔ ' + bef;
  var cash = function (x) { return Math.max(0, x.gross - x.dep - x.credit); };
  var units = function (x) { return (x.products || []).reduce(function (t, y) { return t + Number(y.units || 0); }, 0); };
  var sellers = function (x) { return (x.branches || []).filter(function (y) { return y.v > 0.004; }).length; };
  var dA = Math.max(1, waDays_(pp.from, pp.to)), dP = Math.max(1, waDays_(pp.pFrom, pp.pTo));
  var B = [{ k: 'pairs', t: t0, now: now, before: bef, items: [[V.sales, R(A.gross), R(P.gross)], [M.cash, R(cash(A)), R(cash(P))], [V.card, R(A.dep), R(P.dep)], [V.credit, R(A.credit), R(P.credit)],
    [V.net, R(A.net), R(P.net)], [V.units, R(units(A)), R(units(P))], [M.sellers, sellers(A), sellers(P)], [M.avgD, R(A.gross / dA), R(P.gross / dP)]] }];
  var pb = Object.create(null); (P.products || []).forEach(function (x) { pb[x.name] = x.units; });
  var pn = (A.products || []).map(function (x) { return x.name; }); (P.products || []).forEach(function (x) { if (pn.indexOf(x.name) < 0) pn.push(x.name); });
  var pa = Object.create(null); (A.products || []).forEach(function (x) { pa[x.name] = x.units; });
  if (pn.length) B.push({ k: 'pairs', t: (WA_LG_[lang] || WA_LG_.en).qtyH + ': ' + t0, now: now, before: bef, items: pn.slice(0, 10).map(function (k) { return [k, R(pa[k] || 0), R(pb[k] || 0)]; }) });
  var ba = Object.create(null), bb = Object.create(null), bn = [];
  (A.branches || []).forEach(function (x) { var k = waTrName_(x.name, lang); ba[k] = (ba[k] || 0) + x.v; if (bn.indexOf(k) < 0) bn.push(k); });
  (P.branches || []).forEach(function (x) { var k = waTrName_(x.name, lang); bb[k] = (bb[k] || 0) + x.v; if (bn.indexOf(k) < 0) bn.push(k); });
  bn.sort(function (x, y) { return (ba[y] || 0) - (ba[x] || 0); });
  if (bn.length > 1) B.push({ k: 'pairs', t: M.br.split(/\s+/)[0] + ': ' + t0, now: now, before: bef, items: bn.slice(0, 12).map(function (k) { return [k, R(ba[k] || 0), R(bb[k] || 0)]; }) });
  return B;
}
// yesterday's sales analysis (the day against the same day last week, the weeks, the branch heat map), the
// collections analysis and the branches month by month, added to a report that only had its own blocks
function waMoreAnalysis_(B, user, day, sd, col, ml, T, lang) {
  var safe = function (f) { try { return f(); } catch (e) { return null; } };
  if (sd && sd.gross > 0.004) {
    var vx = safe(function () { var x = waVideoData_(sd, lang), w = safe(function () { return waVideoWeek_(user, day, null, sd, lang); }); if (x && w) for (var k in w) x[k] = w[k]; return x; });
    if (vx) safe(function () { waAddAnalysis_(B, vx, lang); });
  }
  if (col && col.cv) safe(function () {
    var cv = Object.assign({}, col.cv);
    if (cv.dow) cv.dow = Object.assign({}, cv.dow, { t: String(T.colH).replace(/[:：]\s*$/, '') + ' · ' + cv.dow.t });
    waAddAnalysis_(B, cv, lang);
  });
  if (ml) { var M = WA_MX_[lang] || WA_MX_.en; safe(function () { waMonthlyBlocks_(ml, T, lang).forEach(function (b) { if (b.k === 'heat' && b.t === M.br) B.push(b); }); }); }
  return B;
}
function waMonthlyLines_(user, T, lang, n, place) {
  var G = WA_LG_[lang] || WA_LG_.en, m = waMoney_, LINE = '━━━━━━━━━━━━━━', out = [], rows = [];
  var spans = waMonthSpans_(n);
  for (var i = 0; i < spans.length; i++) {
    var sd = waSalesRange_(user, spans[i].from, spans[i].to, place);
    if (!sd) return null;
    var coh = ((sd.rep || {}).cohort || {}).totals || {};
    rows.push({ s: spans[i], sd: sd, gross: sd.gross, net: sd.net, banked: Number(coh.deposited || 0), left: Math.max(0, Number(coh.remaining || 0)), units: sd.products.reduce(function (t, p) { return t + p.units; }, 0) });
  }
  // the months before the first sale say nothing (the system went live in September 2026)
  while (rows.length && !(rows[0].gross > 0.004)) rows.shift();
  var span = (n >= 11 ? T.mSpan : T.mSpanFew).replace('{n}', n);
  out.push('*🗓️ ' + T.mH + '*' + (place ? '  ·  📍 ' + place.name : ''), '_' + span + ' (' + waDayShort_(spans[0].from) + ' – ' + waDayShort_(spans[spans.length - 1].to) + ')_');
  var res = { lines: out, rows: rows, gross: 0, net: 0, banked: 0, left: 0, units: 0, best: null };
  // the owner, 2026-12-14: "cash remaining" read as cash still out though it was banked; say all three
  var cashLine = function (r) { return '      💵 ' + T.mNet + ':  ' + m(r.net) + '  ·  🏦 ' + T.mBanked + ':  ' + m(r.banked) + '  ·  ⏳ ' + T.mNotBanked + ':  ' + (r.left > 0.004 ? '*' + m(r.left) + '*' : '0.00 ✅'); };
  if (!rows.length) { out.push('', T.mNone); return res; }
  out.push('', LINE);
  // each month's share of the period's total (the owner, 2026-12-14: "% of the total to date")
  var allG = rows.reduce(function (t, r) { return t + r.gross; }, 0);
  rows.forEach(function (r, k) {
    var chg = '', shr = allG > 0.004 ? (r.gross / allG * 100).toFixed(1) + '%' : '';
    if (r.s.partial) {
      var pd = waSalesRange_(user, r.s.pFrom, r.s.pTo, place);
      r.prev = pd ? pd.gross : 0;
      chg = waPct_(r.gross, pd ? pd.gross : 0, T) + ' _(' + T.mSameDays + ')_';
    } else if (k > 0) chg = waPct_(r.gross, rows[k - 1].gross, T);
    out.push('', '▫️ *' + waMonthName_(r.s.ym, lang) + '*' + (r.s.partial ? '  _' + T.mToDate.replace('{day}', waDayShort_(r.s.to)) + '_' : ''),
      '      ' + T.gross + ':  *' + m(r.gross) + '*' + (chg ? '   ' + chg : ''),
      cashLine(r),
      '      ' + G.qtyT + ':  ' + waQty_(r.units) + (shr ? '  ·  ' + T.mShare + ':  *' + shr + '*' : ''));
    res.gross += r.gross; res.net += r.net; res.banked += r.banked; res.left += r.left; res.units += r.units;
    if (!res.best || r.gross > res.best.gross) res.best = r;
  });
  var full = rows.filter(function (r) { return !r.s.partial; });
  out.push('', LINE, '*🧮 ' + T.mTotal + '*',
    '      ' + T.gross + ':  *' + m(res.gross) + ' ' + T.sar + '*', cashLine(res), '      ' + G.qtyT + ':  ' + waQty_(res.units) + ' ' + G.unit);
  out.push('', '🏆 ' + T.mBest + ':  *' + waMonthName_(res.best.s.ym, lang) + '*  (' + m(res.best.gross) + ')');
  if (full.length >= 2) out.push('📏 ' + T.mAvg + ':  ' + m(full.reduce(function (t, r) { return t + r.gross; }, 0) / full.length));
  // growth (the owner, 2026-12-14): first full month to the last, and the average change month on month
  if (full.length >= 2 && full[0].gross > 0.004) {
    var steps = [];
    for (var gi = 1; gi < full.length; gi++) if (full[gi - 1].gross > 0.004) steps.push((full[gi].gross - full[gi - 1].gross) / full[gi - 1].gross * 100);
    var avgG = steps.length ? steps.reduce(function (t, x) { return t + x; }, 0) / steps.length : 0;
    out.push('', '*📈 ' + T.mGrowth + '*',
      '      ' + waMonthName_(full[0].s.ym, lang) + ' → ' + waMonthName_(full[full.length - 1].s.ym, lang) + ':  ' + waPct_(full[full.length - 1].gross, full[0].gross, T),
      '      ' + T.mAvgGrowth + ':  ' + (avgG > 0.05 ? '🟢 ▲ ' : avgG < -0.05 ? '🔴 ▼ ' : '⚪ ') + Math.abs(avgG).toFixed(1) + '%');
  }
  out.push('', LINE, '', T.mHint);
  return res;
}
// The collection report: the requests of the period (by their sales day, as the Collections screen counts them),
// followed to the bank, what is left and who holds it, then every request still not banked whatever its day
function waCollectLines_(user, T, lang, p, place) {
  var m = waMoney_, LINE = '━━━━━━━━━━━━━━', out = [];
  var res = actionCollectionsData_({}, user);
  if (!res || !res.ok) return null;
  var locs = Object.create(null), users = Object.create(null);
  readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) { if (l && l.id) locs[l.id] = l; });
  readSheetRO_(SHEETS.USERS).forEach(function (u) { if (u && u.id) users[u.id] = u; });
  var inPlace = function (r) {
    if (!place) return true;
    if (place.locationId) return r.locationId === place.locationId;
    var l = locs[r.locationId];
    if (place.clusterId) return !!(l && l.clusterId === place.clusterId);
    return !!(l && l.city === place.city);
  };
  var live = (res.requests || []).filter(function (r) { return r.stage !== 'rejected' && inPlace(r); });
  var dayOf = function (r) { return String(r.handoffDate || r.createdAt || '').slice(0, 10); };
  var inP = live.filter(function (r) { var d = dayOf(r); return d >= p.from && d <= p.to && r.stage !== 'returned'; });
  var sum = function (list, f) { return list.reduce(function (s, r) { return s + Number(f(r) || 0); }, 0); };
  var amt = function (r) { return r.blind ? 0 : Number(r.amount || 0); };
  out.push('*💼 ' + T.colH + '*' + (place ? '  ·  📍 ' + place.name : ''), '_' + waPeriodText_(p) + '_');
  var stages = [['deputy', T.cDeputy, '⏳'], ['pending', T.cPend, '📨'], ['moving', T.cMoving, '🔁'], ['held', T.cHeld, '👜'], ['disputed', T.cDisputed, '⚠️']];
  var total = sum(inP, function (r) { return r.blind ? r.sentAmount : r.amount; }), dep = sum(inP.filter(function (r) { return r.stage === 'deposited'; }), amt);
  var rem = Math.max(0, Math.round((total - dep) * 100) / 100), shortT = sum(inP, function (r) { return r.shortfall > 0 ? r.shortfall : 0; });
  if (!inP.length) out.push('', fill_(T.cNone, { period: waPeriodText_(p) }));
  else {
    out.push('', LINE);
    out.push('📤 *' + T.cSent + '*', '      *' + m(total) + ' ' + T.sar + '*  (' + inP.length + ' ' + T.cReq + ')');
    out.push('', '🏦 *' + T.cDep + '*', '      *' + m(dep) + '*  ·  ' + T.cBanked + ' ' + (total > 0.004 ? (dep / total * 100).toFixed(1) : '0.0') + '%');
    out.push('', '⏱️ *' + T.cRem + '*', '      *' + m(rem) + ' ' + T.sar + '*');
    if (shortT > 0.004) out.push('', '❗ ' + T.cShort + ':  *' + m(shortT) + '*');
    var where = stages.map(function (st) { var l = inP.filter(function (r) { return r.stage === st[0]; }); return [st, l.length, sum(l, amt)]; }).filter(function (x) { return x[1]; });
    if (where.length) {
      out.push('', LINE, '*📍 ' + T.cWhere + '*', LINE, '');
      where.forEach(function (x) { out.push(x[0][2] + ' ' + x[0][1] + ':  *' + m(x[2]) + '*  (' + x[1] + ')'); });
    }
  }
  // every request not banked yet, whatever its day: the cash still out
  var open = live.filter(function (r) { return r.stage !== 'deposited' && r.stage !== 'returned'; }), colL = [], locL = [];
  if (open.length) {
    var byCol = Object.create(null), byLoc = Object.create(null);
    open.forEach(function (r) {
      var who = r.holder || r.toUserId || '', a2 = amt(r);
      (byCol[who] = byCol[who] || { v: 0, n: 0 }).v += a2; byCol[who].n++;
      var ln = (locs[r.locationId] || {}).name || '—';
      byLoc[ln] = (byLoc[ln] || 0) + a2;
    });
    out.push('', LINE, '*🧭 ' + T.cAllOpen + '*', LINE, '', '      *' + m(sum(open, amt)) + ' ' + T.sar + '*  (' + open.length + ' ' + T.cReq + ')');
    out.push('', '👤 *' + T.cByCol + '*');
    Object.keys(byCol).sort(function (x, y) { return byCol[y].v - byCol[x].v; }).slice(0, 8).forEach(function (k, i) {
      out.push((i + 1) + '. ' + waTrName_(((users[k] || {}).name) || '—', lang) + ':  *' + m(byCol[k].v) + '*  (' + byCol[k].n + ')');
    });
    colL = Object.keys(byCol).sort(function (x, y) { return byCol[y].v - byCol[x].v; }).slice(0, 8).map(function (k) { return [waTrName_(((users[k] || {}).name) || '—', lang), byCol[k].v]; });
    locL = Object.keys(byLoc).sort(function (x, y) { return byLoc[y] - byLoc[x]; }).slice(0, 8).map(function (k) { return [waTrName_(k, lang), byLoc[k]]; });
    if (!(place && place.locationId)) {
      out.push('', '🏪 *' + T.cByBranch + '*');
      Object.keys(byLoc).sort(function (x, y) { return byLoc[y] - byLoc[x]; }).slice(0, 5).forEach(function (k, i) { out.push((i + 1) + '. ' + waTrName_(k, lang) + ':  *' + m(byLoc[k]) + '*'); });
    }
  }
  out.push('', LINE);
  // for the dashboard picture: what was sent each of the last 30 days, the open cash by age, the counts
  var days = Object.create(null), d30 = waAddDays_(p.to, -29);
  live.forEach(function (r) { var d = dayOf(r); if (d >= d30 && d <= p.to && r.stage !== 'returned') days[d] = (days[d] || 0) + Number(r.blind ? r.sentAmount : r.amount || 0); });
  var ages = [0, 0, 0, 0], tday = todayRiyadh_();
  open.forEach(function (r) { var a = waDays_(dayOf(r) || tday, tday) - 1; ages[a <= 1 ? 0 : a <= 3 ? 1 : a <= 7 ? 2 : 3] += amt(r); });
  var cv = null;
  try { cv = waCollectVideo_(live, dayOf, amt, p.to, locs, users, lang); } catch (eCV) { cv = null; }
  return { cv: cv, lines: out, total: total, dep: dep, rem: rem, open: sum(open, amt), stages: where || [], byCol: colL, byLoc: locL,
    days: days, ages: ages, n: inP.length, openN: open.length, holders: colL.length, shortT: shortT, to: p.to };
}
// the collections video's comparisons (the owner, 2026-12-15): the day against the same weekday a week before,
// this week against last week by day name, this month against last month week by week, branches and collectors by day
// the picture carries the same analysis as the video (the owner, 2026-12-16: "the pic missed a lot of details"):
// the payment split after the key figures, the comparisons after the periods, the calendar after the 30 days,
// the heat maps after the months; each goes where its neighbour is, or at the end
function waAddAnalysis_(B, w, lang) {
  if (!w) return;
  var X = WA_VIDX_[lang] || WA_VIDX_.en;
  var at = function (k) { var i = -1; B.forEach(function (b, j) { if (b && b.k === k) i = j; }); return i; };
  var put = function (afterK, blocks) { blocks = blocks.filter(Boolean); if (!blocks.length) return; var i = at(afterK); if (i < 0) i = B.length - 1; B.splice.apply(B, [i + 1, 0].concat(blocks)); };
  if (w.pay && w.pay.parts && w.pay.parts.length > 1) put('tiles', [{ k: 'stack', pay: 1, t: w.pay.t, parts: w.pay.parts, rows: [] }]);
  var pairs = function (p) { return p && p.items && p.items.length ? { k: 'pairs', t: p.t, now: p.now, before: p.before, items: p.items } : null; };
  var gb = function (p) { return p && p.items && p.items.length ? { k: 'gbars', t: p.t, now: p.now, before: p.before, items: p.items, sumNow: p.sumNow, sumBefore: p.sumBefore, range: p.range || '' } : null; };
  put(at('periods') >= 0 ? 'periods' : 'tiles', [pairs(w.dow), pairs(w.dowProd), gb(w.week), gb(w.mweek)]);
  var hb = function (p) { return p && p.rows && p.rows.length ? { k: 'heat', t: p.t, days: p.days, rows: p.rows, tw: X.totW } : null; };
  B.push.apply(B, [hb(w.heat), hb(w.heat2)].filter(Boolean));
  // the calendar beside the 30-day chart that carries it
  for (var i = 0; i < B.length; i++) if (B[i] && B[i].k === 'cols' && B[i].cal && (B[i].items || []).length >= 28) {
    B.splice(i + 1, 0, { k: 'cal', t: B[i].cal.t, d0: B[i].cal.d0, wd: B[i].cal.wd, best: X.bestDay, items: B[i].items.slice(-30).map(function (x) { return Number(x[1] || 0); }) });
    break;
  }
}
function waCollectVideo_(live, dayOf, amt, day, locs, users, lang) {
  var X = WA_VIDX_[lang] || WA_VIDX_.en, R = function (n) { return Math.round(Number(n || 0)); };
  var reqs = live.filter(function (r) { return r.stage !== 'returned'; });
  var sent = function (r) { return Number(r.blind ? r.sentAmount : r.amount || 0); };
  var byDay = Object.create(null);
  reqs.forEach(function (r) {
    var d = dayOf(r); if (!d) return;
    var x = byDay[d] || (byDay[d] = { s: 0, b: 0, o: 0, n: 0, sh: 0, br: Object.create(null) });
    x.s += sent(r); x.n++; x.br[r.locationId || ''] = 1;
    if (r.stage === 'deposited') x.b += amt(r); else x.o += amt(r);
    if (r.shortfall > 0) x.sh += Number(r.shortfall);
  });
  var g = function (d) { return byDay[d] || { s: 0, b: 0, o: 0, n: 0, sh: 0, br: {} }; };
  var dnm = function (d) { return X.days[new Date(d + 'T12:00:00Z').getUTCDay()]; };
  var out = {}, wd = waAddDays_(day, -7), a = g(day), b = g(wd);
  if (a.n || b.n) out.dow = { t: day === todayRiyadh_() ? X.dowT : X.dow, now: dnm(day) + ' ' + day.slice(8, 10) + '/' + day.slice(5, 7), before: dnm(wd) + ' ' + wd.slice(8, 10) + '/' + wd.slice(5, 7),
    items: [[X.cSent, R(a.s), R(b.s)], [X.cReq, a.n, b.n], [X.cAvg, a.n ? R(a.s / a.n) : 0, b.n ? R(b.s / b.n) : 0], [X.cBr, Object.keys(a.br).length, Object.keys(b.br).length],
      [X.cShort, R(a.sh), R(b.sh), 1]] };
  // this week, Sunday on, against the same days of last week
  var dw = new Date(day + 'T12:00:00Z').getUTCDay(), st = waAddDays_(day, -dw), ls = waAddDays_(st, -7), items = [], tn = 0, tb = 0;
  for (var i = 0; i < 7; i++) { var d1 = waAddDays_(st, i), d0 = waAddDays_(ls, i), has = i <= dw; if (has) { tn += g(d1).s; tb += g(d0).s; } items.push([X.days[i], has ? R(g(d1).s) : null, R(g(d0).s)]); }
  if (tn || tb) out.week = { t: X.weekC, now: X.thisW, before: X.lastW, items: items, sumNow: R(tn), sumBefore: R(tb), range: X.days[0] + (dw ? ' - ' + X.days[dw] : '') };
  // this month against last month, week by week; the running week only against the same days
  var ms = day.slice(0, 8) + '01', lmEnd = waAddDays_(ms, -1), lms = lmEnd.slice(0, 8) + '01', dn = Number(day.slice(8, 10)), ldim = Number(lmEnd.slice(8, 10));
  var wks = [], sn = 0, sb = 0;
  for (var k = 0; k < 5; k++) {
    var a1 = 1 + 7 * k, a2 = k === 4 ? 31 : 7 * k + 7, cur = a1 <= dn, upTo = Math.min(a2, dn), nv = 0, bv = 0;
    if (a1 > Math.max(ldim, dn)) break;
    for (var dd = a1; dd <= a2; dd++) {
      var p2 = dd < 10 ? '0' + dd : String(dd);
      if (cur && dd <= dn) nv += g(ms.slice(0, 8) + p2).s;
      if (dd <= ldim && (!cur || dd <= upTo)) bv += g(lms.slice(0, 8) + p2).s;
    }
    if (cur) { sn += nv; sb += bv; }
    wks.push([X.wk + ' ' + (k + 1) + ' (' + a1 + '-' + (cur ? upTo : Math.min(a2, ldim)) + ')', cur ? R(nv) : null, R(bv)]);
  }
  if (sn || sb) out.mweek = { t: X.mweekC, now: waMonthName_(day.slice(0, 7), lang), before: waMonthName_(lmEnd.slice(0, 7), lang), items: wks, sumNow: R(sn), sumBefore: R(sb), range: '1-' + dn };
  // the last 14 days, by branch and by collector: the ten largest each
  var h0 = waAddDays_(day, -13), days = [];
  for (var hi = 0; hi < 14; hi++) { var hd = waAddDays_(h0, hi); days.push([X.wd[new Date(hd + 'T12:00:00Z').getUTCDay()], hd.slice(8, 10)]); }
  var grid = function (keyOf, nameOf) {
    var G = Object.create(null);
    reqs.forEach(function (r) {
      var d = dayOf(r), gi = d ? Math.round((new Date(d + 'T12:00:00Z') - new Date(h0 + 'T12:00:00Z')) / 864e5) : -1;
      if (gi < 0 || gi > 13) return;
      var key = keyOf(r); if (!key) return;
      (G[key] || (G[key] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))[gi] += sent(r);
    });
    return Object.keys(G).map(function (k2) { var v = G[k2]; return [waTrName_(nameOf(k2), lang), v.map(R), R(v.reduce(function (t, x) { return t + x; }, 0))]; })
      .sort(function (p1, q1) { return q1[2] - p1[2]; }).slice(0, 10);
  };
  var hb = grid(function (r) { return r.locationId; }, function (k2) { return (locs[k2] || {}).name || '—'; });
  if (hb.length > 1) out.heat = { t: X.heatC, days: days, rows: hb };
  var hk = grid(function (r) { return r.toUserId; }, function (k2) { return (users[k2] || {}).name || '—'; });
  if (hk.length > 1) out.heat2 = { t: X.heatK, days: days, rows: hk };
  return out;
}
function waPrevDay_(day) { var d = new Date(String(day) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); }
// "▲ 12.5% vs the day before"; nothing when the day before had no sales
// a range names what it is compared with ("▲ 12.5% (the same days last month)")
function waChange_(now, before, T, against) {
  if (!(before > 0.004)) return '';
  var p = (now - before) / before * 100;
  return (p >= 0 ? '▲ ' : '▼ ') + Math.abs(p).toFixed(1) + '% ' + (against ? '(' + against + ')' : T.vsPrev);
}

// The last full week (Sunday to Saturday), month and quarter before yesterday's, each with the one before it
// (the owner, 2026-12-08: "summary for last week and last month and last Q")
function waLastPeriods_(y, lang) {
  var d = function (s) { return new Date(String(s) + 'T12:00:00Z'); }, iso = function (x) { return x.toISOString().slice(0, 10); };
  var ymd = function (Y, M, D) { return iso(new Date(Date.UTC(Y, M, D, 12))); };
  // the week: the Saturday on or before yesterday closes it
  var wEnd = waAddDays_(y, -((d(y).getUTCDay() + 1) % 7)), wStart = waAddDays_(wEnd, -6);
  var Y = d(y).getUTCFullYear(), M = d(y).getUTCMonth();
  var qs = Math.floor(M / 3) * 3, qn = function (m0, Y0) { var mm = ((m0 % 12) + 12) % 12, yy = Y0 + Math.floor(m0 / 12); return 'Q' + (Math.floor(mm / 3) + 1) + ' ' + yy; };
  return [
    { k: 'w', from: wStart, to: wEnd, pFrom: waAddDays_(wStart, -7), pTo: waAddDays_(wEnd, -7), name: waDayShort_(wStart).slice(0, 5) + ' - ' + waDayShort_(wEnd).slice(0, 5) },
    { k: 'm', from: ymd(Y, M - 1, 1), to: ymd(Y, M, 0), pFrom: ymd(Y, M - 2, 1), pTo: ymd(Y, M - 1, 0), name: waMonthName_(ymd(Y, M - 1, 1).slice(0, 7), lang) },
    { k: 'q', from: ymd(Y, qs - 3, 1), to: ymd(Y, qs, 0), pFrom: ymd(Y, qs - 6, 1), pTo: ymd(Y, qs - 3, 0), name: qn(qs - 3, Y) }
  ];
}
function waDays_(from, to) { return Math.round((new Date(to + 'T12:00:00Z') - new Date(from + 'T12:00:00Z')) / 864e5) + 1; }
// The full report as one picture (the owner, 2026-12-08: "full page report full with all dashboards and
// charts"): key figures, yesterday's cash equation, 30 days and 12 months of sales, the leading branches and
// products, collections and where the cash is, and what waits on the person. Every block comes from the same
// scoped reads as the text replies; a block the person may not see (or that is empty) is left out, never an
// error. Each read runs once. Returns {spec, lines}: the page for server/wa-card.mjs and its summary (the
// caption, or the text when no picture can be sent).
function waFullPage_(user, T, lang) {
  var G = WA_LG_[lang] || WA_LG_.en, m = waMoney_, y = yesterdayRiyadh_(), B = [], tiles = [], sumL = [];
  var R = function (n) { return Math.round(Number(n || 0)); };
  var safe = function (f) { try { return f(); } catch (e) { return null; } };
  var company = isCompanyWide_(user.role);
  var sd = safe(function () { return waSalesDay_(user, y); });
  var prev = sd ? safe(function () { return waSalesDay_(user, waPrevDay_(y)); }) : null;
  var dash = safe(function () { return actionDashboard_({}, user); }) || {};
  var pa = safe(function () { return actionMyPendingActions_({}, user); }) || {};
  var missRows = company && sd ? safe(function () { return missingEntryRows_(y); }) : null, missing = missRows ? missRows.length : null;
  // the key figures
  if (sd) {
    var pct = prev && prev.gross > 0.004 ? (sd.gross - prev.gross) / prev.gross * 100 : null;
    tiles.push([T.sSalesY, m(sd.gross), pct == null ? '' : Math.abs(pct).toFixed(1) + '% ' + T.vsPrev, pct == null ? '' : pct >= 0 ? 'up' : 'down']);
    tiles.push([G.cashLeft, m(sd.net), '', '']);
    tiles.push([G.dep, m(sd.dep), '', '']);
    if (missing != null) tiles.push([T.fBranches, String(sd.branches.length), T.of + ' ' + (sd.branches.length + missing) + (missing ? '   ' + missing + ' ' + T.fMiss : ''), missing ? 'down' : 'ok']);
  }
  if (company && dash.companyOutstanding != null) tiles.push([T.sOut, m(dash.companyOutstanding), '', '']);
  else if (Number(dash.heldAmount || 0) > 0.004) tiles.push([T.fHeld, m(dash.heldAmount), '', '']);
  var by = Object.create(null), order = [], pendN = 0;
  ((pa && pa.items) || []).forEach(function (it) {
    if (!by[it.kind]) { by[it.kind] = { n: 0, a: 0 }; order.push(it.kind); }
    by[it.kind].n += Number(it.count || 0); by[it.kind].a += Number(it.amount || 0); pendN += Number(it.count || 0);
  });
  tiles.push([T.sPending, String(pendN), '', pendN ? 'warn' : 'ok']);
  B.push({ k: 'tiles', items: tiles.slice(0, 6) });
  // yesterday's equation
  if (sd && sd.gross > 0.004) B.push({ k: 'eq', t: T.fEq, rows: waEqRows_(sd, G, T) });
  // last week, last month, last quarter, each against the one before it
  var perL = [], perD = [];
  if (sd) {
    var LBL = { w: T.fLW, m: T.fLM, q: T.fLQ };
    var per = waLastPeriods_(y, lang).map(function (p) {
      var a = safe(function () { return waSalesRange_(user, p.from, p.to); }), b = safe(function () { return waSalesRange_(user, p.pFrom, p.pTo); });
      if (!a) return null;
      perD.push({ k: p.k, from: p.from, to: p.to, g: a.gross, pg: b ? b.gross : 0 });
      var units = a.products.reduce(function (t, x) { return t + x.units; }, 0), best = a.branches.filter(function (x) { return x.v > 0.004; }).sort(function (u, v) { return v.v - u.v; })[0];
      var pg = b ? b.gross : 0, pct = pg > 0.004 ? (a.gross - pg) / pg * 100 : null;
      perL.push('▫️ ' + LBL[p.k] + ' (' + p.name + '):  *' + m(a.gross) + '*' + (pct == null ? '' : '  _' + (pct >= 0 ? '▲ ' : '▼ ') + Math.abs(pct).toFixed(1) + '%_'));
      return { l: LBL[p.k], d: p.name, v: R(a.gross), pv: R(pg), c: pct == null ? null : Math.round(pct * 10) / 10,
        rows: [[T.fDaily, m(a.gross / waDays_(p.from, p.to))], [T.fNet, m(a.net)], [T.fUnits, String(waAiR2_(units))]].concat(best && a.branches.length > 1 ? [[T.fBestBr, waTrName_(best.name, lang)]] : []) };
    }).filter(function (x) { return x && (x.v > 0 || x.pv > 0); });
    if (per.length) B.push({ k: 'periods', t: T.fPer, n: T.fPerN, cur: T.fTotal, prev: T.fPrevP, none: T.fNoPrev, items: per });
  }
  // 30 days, every day shown (a day without sales is a zero)
  var tr = sd ? safe(function () { return waSalesRange_(user, waAddDays_(y, -29), y); }) : null;
  if (tr) {
    var bd = Object.create(null), items = [], tot = 0;
    (tr.rep.byDate || []).forEach(function (r) { bd[String(r.date).slice(0, 10)] = Number(r.total || 0); });
    for (var i = 29; i >= 0; i--) { var d = waAddDays_(y, -i); tot += bd[d] || 0; items.push([d.slice(8, 10) + '.' + d.slice(5, 7), R(bd[d])]); }
    if (tot > 0.004) B.push({ k: 'cols', t: T.fTrend, n: T.fTotal + '  ' + m(tot) + '      ' + T.fAvg + '  ' + m(tot / 30), items: items });
  }
  // 12 months; the month in progress is marked
  var ml = sd ? safe(function () { return waMonthlyLines_(user, T, lang, 12, null); }) : null;
  if (ml && ml.rows.length) {
    var mn = WA_MONTHS_[lang] || WA_MONTHS_.en, hasPart = ml.rows.some(function (r) { return r.s.partial; });
    B.push({ k: 'cols', t: T.fMonths, n: T.fTotal + '  ' + m(ml.gross) + (ml.best ? '      ' + T.fBest + '  ' + waMonthName_(ml.best.s.ym, lang) : ''),
      p: hasPart ? T.fPartial : '', items: ml.rows.map(function (r) { return [mn[Number(r.s.ym.slice(5, 7)) - 1], R(r.gross), r.s.partial ? 1 : 0, r.s.ym.slice(0, 4)]; }) });
  }
  // the leading branches and products of yesterday
  if (sd) {
    var br = sd.branches.filter(function (b) { return b.v > 0.004; }).slice(0, 10);
    if (br.length > 1) B.push({ k: 'bars', t: T.fTop, items: br.map(function (b) { return [waTrName_(b.name, lang), R(b.v)]; }) });
    if (sd.products.length) B.push({ k: 'bars', t: T.fProd, q: 1, items: sd.products.slice(0, 8).map(function (p) { return [p.name, waAiR2_(p.units)]; }) });
  }
  // collections: yesterday's requests by stage, then all cash not banked by collector and by branch
  var col = safe(function () { return waCollectLines_(user, T, lang, waPeriod_('', T), null); });
  if (col && (col.total > 0.004 || col.open > 0.004)) {
    if (col.total > 0.004) {
      var parts = [['dep', T.cDep, R(col.dep)]].concat((col.stages || []).map(function (x) { return [x[0][0], x[0][1], R(x[2])]; }))
        .filter(function (x) { return x[2] > 0; });
      B.push({ k: 'stack', t: T.fCol, parts: parts, rows: [[T.cSent, m(col.total)], [T.cDep, m(col.dep)], [T.cRem, m(col.rem)]] });
    }
    if (col.byCol && col.byCol.length) B.push({ k: 'bars', t: T.fColBy, n: T.cAllOpen + '  ' + m(col.open), items: col.byCol.map(function (x) { return [x[0], R(x[1])]; }) });
    if (col.byLoc && col.byLoc.length > 1) B.push({ k: 'bars', t: T.fBrRem, items: col.byLoc.map(function (x) { return [x[0], R(x[1])]; }) });
  }
  // the analysis the sales and collections reports carry (2026-12-16, the owner: all reports)
  waMoreAnalysis_(B, user, y, sd, col, ml, T, lang);
  // what waits on the person
  B.push({ k: 'list', t: T.fPend, items: order.length ? order.map(function (k) { var x = by[k]; return [T.kinds[k] || k, String(x.n), x.a > 0.004 ? m(x.a) + ' ' + T.sar : '']; }) : [[T.fNoPend, '']] });
  var hm = Utilities.formatDate(new Date(), 'Asia/Riyadh', 'HH:mm');
  var spec = { page: 1, lang: lang, title: T.fH, sub: T.cardSub + ' · ' + waDayShort_(y), unit: T.sar, foot: fill_(T.fAsOf, { time: hm }), b: B };
  // the summary: the caption under the picture, or the text when no picture can be sent
  sumL.push('*🖼️ ' + T.fH + '*  ·  ' + waDayShort_(y), '');
  tiles.forEach(function (t) { sumL.push('▫️ ' + t[0] + ':  *' + t[1] + '*' + (t[2] ? '  _' + t[2] + '_' : '')); });
  if (col && col.total > 0.004) sumL.push('▫️ ' + T.cRem + ':  *' + m(col.rem) + '*');
  if (perL.length) sumL.push('') && perL.forEach(function (x) { sumL.push(x); });
  return { spec: spec, lines: sumL, d: { sd: sd, prev: prev, missing: missing, out: company && dash.companyOutstanding != null ? Number(dash.companyOutstanding || 0) : null, held: Number(dash.heldAmount || 0), pendN: pendN, per: perD, colRem: col && col.total > 0.004 ? col.rem : 0 }, news: safe(function () { return waPaperNews_(lang, { sd: sd, tr: tr, prev: prev, day: y, rng: null, missing: missRows }); }) };
}
// Every menu answer as a full tall picture (the owner, 2026-12-09: "all lists fully png, sales and collections and
// all"): the answer's own key figures as tiles, its equation, then the charts its branch of waAnswer_ added
// (out.extra), drawn by server/wa-page.mjs from the same live reads as the text.
function waAnswerPage_(spec, extra, T) {
  if (!spec) return null;
  var tiles = [[spec.bigLabel || spec.title, String(spec.big) + (spec.unit ? ' ' + spec.unit : ''), '', '']];
  (spec.rows || []).forEach(function (r) { if (r && !(r[0] === spec.bigLabel && r[1] === spec.big)) tiles.push([r[0], String(r[1]), '', '']); });
  var B = [{ k: 'tiles', items: tiles.slice(0, 6) }];
  if (spec.eq && spec.eq.length) B.push({ k: 'eq', t: spec.eqT || T.fEq, rows: spec.eq });
  (extra || []).forEach(function (b) { if (b && b.items ? b.items.length : b) B.push(b); });
  var hm = Utilities.formatDate(new Date(), 'Asia/Riyadh', 'HH:mm');
  return { page: 1, lang: spec.lang, title: spec.title, sub: spec.sub, unit: T.sar, foot: fill_(T.fAsOf, { time: hm }), b: B };
}
// the leading branches and products of a sales read, and its days when it spans more than one
var WA_PG_ = { ar: { top: 'الفروع حسب المبيعات', prod: 'الأصناف المباعة (وحدات)', days: 'المبيعات يوماً بيوم' },
  en: { top: 'Branches by sales', prod: 'Products sold (units)', days: 'Sales day by day' },
  ur: { top: 'فروخت کے لحاظ سے برانچیں', prod: 'فروخت شدہ اشیاء (یونٹ)', days: 'روزانہ فروخت' } };
// The sales answer's picture as a full dashboard (the owner, 2026-12-14: "the yesterday sales picture is very small,
// I need it full with every chart, card and detail"): six cards, the cash equation, the periods against the ones
// before them, 30 days, 12 months, branches, products and the collections, all for the place asked about.
var WA_DASH_ = {
  ar: { posNote: 'تودع مباشرة في البنك', ddep: 'إيداعات الموازنات', sales: 'المبيعات', card: 'مبيعات الشبكة (POS)', net: 'صافي النقد', dep: 'المودع', br: 'الفروع', units: 'الوحدات المباعة', trend: 'المبيعات آخر 30 يوماً', months: 'المبيعات شهراً بشهر', col: 'التحصيل', top: 'الفروع حسب المبيعات', prod: 'الأصناف الأكثر بيعاً (وحدات)', credit: 'المبيعات الآجلة', avg: 'متوسط الفرع', cashShare: 'نسبة النقد', spark: 'آخر 30 يوماً' },
  en: { posNote: 'Deposited straight to the bank', ddep: 'Other bank deposits', sales: 'Sales', card: 'POS sales', net: 'Net cash', dep: 'Deposited', br: 'Branches', units: 'Units sold', trend: 'Sales, last 30 days', months: 'Sales month by month', col: 'Collections', top: 'Branches by sales', prod: 'Top products (units)', credit: 'Credit sales', avg: 'Average per branch', cashShare: 'Paid in cash', spark: 'Last 30 days' },
  ur: { posNote: 'سیدھا بینک میں جمع', ddep: 'دیگر بینک جمع', sales: 'فروخت', card: 'کارڈ (POS) فروخت', net: 'خالص نقد', dep: 'جمع شدہ', br: 'برانچیں', units: 'فروخت شدہ یونٹ', trend: 'فروخت، آخری 30 دن', months: 'ماہانہ فروخت', col: 'وصولی', top: 'فروخت کے لحاظ سے برانچیں', prod: 'سب سے زیادہ بکنے والی اشیاء (یونٹ)', credit: 'ادھار فروخت', avg: 'فی برانچ اوسط', cashShare: 'نقد ادائیگی', spark: 'آخری 30 دن' } };
// ---------- The daily newspaper (2026-12-23, the owner: "the pdf should be lets say full newspaper for the day") ----------
// The PDF that follows a sales picture carries more than the picture: the day's story in words, cash and POS as shares
// of sales against the days before, the lowest ten branches, who moved most, expenses and other collections by branch
// and by type. Everything is worked out from the entries the report has already read, so the reply is not slower.
var WA_PAPER_ = {
  ar: { name: 'صحيفة الناقل الأفضل اليومية', sMoney: 'النقد والشبكة', sBranch: 'الفروع', sSpend: 'المصروفات والتحصيلات الأخرى', sProd: 'الأصناف', sComp: 'المقارنات', sTrend: 'الاتجاه العام', sCol: 'التحصيل والإيداع',
    share: 'نسبة النقد والشبكة من إجمالي المبيعات', shareN: 'آخر 8 أيام، كل عمود يمثل 100٪ من مبيعات اليوم', cash: 'نقداً', pos: 'الشبكة POS', credit: 'آجل', vP: 'عن اليوم السابق', vA: 'عن متوسط 7 أيام', vW: 'عن نفس اليوم الأسبوع الماضي', pts: 'نقطة',
    low: 'أقل 10 فروع مبيعاً', lowN: 'من الفروع التي باعت', up: 'أكبر الفروع ارتفاعاً', down: 'أكبر الفروع انخفاضاً', miss: 'فروع لم تُدخل بيانات اليوم', missY: 'فروع لم تُدخل بيانات أمس', more: 'فروع أخرى',
    exB: 'أكثر الفروع مصروفات', exT: 'أكثر أنواع المصروفات', exL: 'أكبر المصروفات منفردة', otB: 'أكثر الفروع في التحصيلات الأخرى', otT: 'أنواع التحصيلات الأخرى', otN: 'تحصيلات لا علاقة لها بالمبيعات', tot: 'الإجمالي', ofS: 'من المبيعات', avg7: 'متوسط آخر 7 أيام', noType: 'بدون نوع',
    kSales: 'المبيعات', kPay: 'طريقة الدفع', kTop: 'في الصدارة', kLow: 'الأقل مبيعاً', kEx: 'المصروفات', kOt: 'تحصيلات أخرى', kMiss: 'لم يُدخلوا', kProd: 'الأكثر بيعاً',
    hSo: 'مبيعات اليوم حتى الآن {v} ريال', hUp: 'المبيعات ترتفع {p} إلى {v} ريال', hDown: 'المبيعات تنخفض {p} إلى {v} ريال', hFlat: 'المبيعات {v} ريال',
    pay: 'النقد {c} من المبيعات والشبكة {o}.', payUp: 'الشبكة أعلى من متوسط 7 أيام بمقدار {d} نقطة.', payDown: 'الشبكة أقل من متوسط 7 أيام بمقدار {d} نقطة.', top: '{b} في المقدمة بمبيعات {v} ريال، أي {p} من الإجمالي.', lowS: '{b} باع الأقل: {v} ريال.',
    ex: 'بلغت المصروفات {v} ريال. أكبر نوع: {t}، وأكثر فرع صرفاً: {b}.', ex0: 'لا مصروفات مسجلة.', ot: 'بلغت التحصيلات الأخرى {v} ريال، وأكثر فرع تحصيلاً: {b}.', ot0: 'لا تحصيلات أخرى مسجلة.', ms: 'لم يُدخل {n} من الفروع شيئاً: {b}.', msK: ' و{k} غيرها', pr: '{t}: بيع منه {n} وحدة.' },
  en: { name: 'The Best Gas Daily', sMoney: 'Cash and POS', sBranch: 'Branches', sSpend: 'Expenses and other collections', sProd: 'Products', sComp: 'Comparisons', sTrend: 'The bigger picture', sCol: 'Collections and banking',
    share: 'Cash and POS as a share of total sales', shareN: 'The last 8 days, each column is 100% of that day\'s sales', cash: 'Cash', pos: 'POS', credit: 'Credit', vP: 'vs the day before', vA: 'vs 7-day average', vW: 'vs same day last week', pts: 'points',
    low: 'The 10 lowest branches', lowN: 'Of the branches that sold', up: 'Branches that rose most', down: 'Branches that fell most', miss: 'Branches with no entry today', missY: 'Branches with no entry yesterday', more: 'more branches',
    exB: 'Branches with the most expenses', exT: 'Biggest types of expense', exL: 'Largest single expenses', otB: 'Branches with most other collections', otT: 'Other collections by type', otN: 'Money collected that is not from sales', tot: 'Total', ofS: 'of sales', avg7: 'Average of the last 7 days', noType: 'No type',
    kSales: 'Sales', kPay: 'How they paid', kTop: 'In the lead', kLow: 'Lowest', kEx: 'Expenses', kOt: 'Other collections', kMiss: 'No entry', kProd: 'Best seller',
    hSo: 'Sales so far today: SAR {v}', hUp: 'Sales up {p} to SAR {v}', hDown: 'Sales down {p} to SAR {v}', hFlat: 'Sales of SAR {v}',
    pay: 'Cash was {c} of sales and POS {o}.', payUp: 'POS is {d} points above its 7-day average.', payDown: 'POS is {d} points below its 7-day average.', top: '{b} leads with SAR {v}, {p} of the total.', lowS: '{b} sold the least: SAR {v}.',
    ex: 'Expenses came to SAR {v}. Biggest type: {t}. Highest branch: {b}.', ex0: 'No expenses recorded.', ot: 'Other collections came to SAR {v}. Highest branch: {b}.', ot0: 'No other collections recorded.', ms: '{n} branches entered nothing: {b}.', msK: ' and {k} more', pr: '{t}: {n} units sold.' },
  ur: { name: 'بیسٹ گیس روزنامہ', sMoney: 'نقد اور کارڈ', sBranch: 'برانچیں', sSpend: 'اخراجات اور دیگر وصولیاں', sProd: 'اشیاء', sComp: 'موازنے', sTrend: 'مجموعی رجحان', sCol: 'وصولی اور بینک',
    share: 'کل فروخت میں نقد اور کارڈ کا حصہ', shareN: 'آخری 8 دن، ہر کالم اس دن کی فروخت کا 100٪', cash: 'نقد', pos: 'کارڈ POS', credit: 'ادھار', vP: 'پچھلے دن سے', vA: '7 دن کی اوسط سے', vW: 'پچھلے ہفتے اسی دن سے', pts: 'پوائنٹ',
    low: 'سب سے کم فروخت والی 10 برانچیں', lowN: 'جن برانچوں نے فروخت کی', up: 'سب سے زیادہ بڑھنے والی برانچیں', down: 'سب سے زیادہ گرنے والی برانچیں', miss: 'آج اندراج نہ کرنے والی برانچیں', missY: 'کل اندراج نہ کرنے والی برانچیں', more: 'مزید برانچیں',
    exB: 'سب سے زیادہ اخراجات والی برانچیں', exT: 'اخراجات کی بڑی اقسام', exL: 'سب سے بڑے انفرادی اخراجات', otB: 'دیگر وصولیوں میں سرفہرست برانچیں', otT: 'دیگر وصولیاں قسم کے لحاظ سے', otN: 'وہ وصولیاں جو فروخت سے نہیں', tot: 'کل', ofS: 'فروخت کا', avg7: 'آخری 7 دن کی اوسط', noType: 'بغیر قسم',
    kSales: 'فروخت', kPay: 'ادائیگی کا طریقہ', kTop: 'سب سے آگے', kLow: 'سب سے کم', kEx: 'اخراجات', kOt: 'دیگر وصولیاں', kMiss: 'اندراج نہیں', kProd: 'سب سے زیادہ فروخت',
    hSo: 'آج اب تک کی فروخت {v} ریال', hUp: 'فروخت {p} بڑھ کر {v} ریال', hDown: 'فروخت {p} کم ہو کر {v} ریال', hFlat: 'فروخت {v} ریال',
    pay: 'فروخت میں نقد {c} اور کارڈ {o} رہا۔', payUp: 'کارڈ 7 دن کی اوسط سے {d} پوائنٹ زیادہ ہے۔', payDown: 'کارڈ 7 دن کی اوسط سے {d} پوائنٹ کم ہے۔', top: '{b} {v} ریال کے ساتھ آگے، کل کا {p}۔', lowS: '{b} کی فروخت سب سے کم: {v} ریال۔',
    ex: 'اخراجات {v} ریال رہے۔ بڑی قسم: {t}، سب سے زیادہ برانچ: {b}۔', ex0: 'کوئی خرچ درج نہیں۔', ot: 'دیگر وصولیاں {v} ریال، سب سے زیادہ برانچ: {b}۔', ot0: 'کوئی دیگر وصولی درج نہیں۔', ms: '{n} برانچوں نے کچھ درج نہیں کیا: {b}۔', msK: ' اور مزید {k}', pr: '{t}: {n} یونٹ فروخت۔' }
};
// whole percentages that always add up to 100 (largest remainder)
function waShare100_(vals) {
  var t = vals.reduce(function (s, v) { return s + v; }, 0); if (!(t > 0.004)) return vals.map(function () { return 0; });
  var raw = vals.map(function (v) { return v / t * 100; }), out = raw.map(Math.floor), left = 100 - out.reduce(function (s, v) { return s + v; }, 0);
  raw.map(function (v, i) { return [v - out[i], i]; }).sort(function (a, b) { return b[0] - a[0]; }).slice(0, left).forEach(function (x) { out[x[1]]++; });
  return out;
}
// o: { sd (the period), tr (30 days up to the day; the period itself for a range), prev, day, rng, missing (rows or null) }
// back: the paper's own blocks by name; null when there is nothing to print
function waPaperNews_(lang, o) {
  var P = WA_PAPER_[lang] || WA_PAPER_.en, X = WA_VIDX_[lang] || WA_VIDX_.en, m = waMoney_, sd = o.sd, day = o.day, rng = o.rng, now = !rng && day === todayRiyadh_();
  if (!sd || !(sd.gross > 0.004)) return null;
  var R2 = function (n) { return Math.round(Number(n || 0) * 100) / 100; }, R = function (n) { return Math.round(Number(n || 0)); };
  var nmC = Object.create(null), nm = function (s) { var k = String(s || ''); if (!(k in nmC)) nmC[k] = waTrName_(k, lang) || k; return nmC[k]; };
  var locN = Object.create(null);
  [o.tr, o.prev, sd].forEach(function (r) { ((r && r.rep && r.rep.byLocation) || []).forEach(function (l) { locN[l.locationId] = l.name; }); });
  var items = Object.create(null);
  [SHEETS.EXPENSE_ITEMS, SHEETS.INCOME_ITEMS].forEach(function (s) { readSheetRO_(s).forEach(function (r) { if (r && r.id) items[r.id] = r.name || r.label || ''; }); });
  var ents = function (r) { return ((r && r.rep && r.rep.entries) || []).filter(function (e) { return e && !e.voided; }); };
  // cash, POS and credit as the sales picture counts them: POS takes in the card money banked straight from the branch
  var pay = function (list) {
    var g = 0, d = 0, c = 0;
    list.forEach(function (e) { g += entrySalesTotal_(e); d += Number(e.posSales || 0) + Number(e.directDepositAmount || 0); c += Number(e.creditSales || 0); });
    return [Math.max(0, g - d - c), Math.max(0, d), Math.max(0, c)];
  };
  var pc = function (p, i) { var t = p[0] + p[1] + p[2]; return t > 0.004 ? p[i] / t * 100 : null; };
  // inside a sentence Arabic and Urdu take their own percent sign: the bold Arabic font has no other
  var PCT = lang === 'en' ? '%' : '\u066A', one = function (v) { return (Math.round(v * 10) / 10).toFixed(1); };
  var cur = ents(sd), all = ents(o.tr || sd), byDay = Object.create(null);
  all.forEach(function (e) { var d = String(e.date).slice(0, 10); (byDay[d] = byDay[d] || []).push(e); });
  var on = function (d) { return byDay[d] || []; }, week = [];
  for (var i = 7; i >= 1; i--) week = week.concat(on(waAddDays_(day, -i)));
  var out = { gross: sd.gross, carDay: rng ? null : day }, p0 = pay(cur), refs = rng ? [[rng.pLabel || '', pay(ents(o.prev))]] : [[P.vP, pay(on(waAddDays_(day, -1)))], [P.vA, pay(week)], [P.vW, pay(on(waAddDays_(day, -7)))]];
  var cols = [];
  for (var j = 7; j >= 0; j--) {
    var dj = waAddDays_(day, -j); if (rng && dj < rng.from) continue;
    var sj = waShare100_(pay(on(dj)));
    cols.push([X.wd[new Date(dj + 'T12:00:00Z').getUTCDay()], dj.slice(8, 10) + '.' + dj.slice(5, 7)].concat(sj));
  }
  out.share = { k: 'share', t: P.share, n: P.shareN, pts: P.pts, items: cols, legend: [['cash', P.cash], ['pos', P.pos], ['credit', P.credit]],
    kp: [['cash', P.cash, 0], ['pos', P.pos, 1]].map(function (k) {
      return [k[0], k[1], one(pc(p0, k[2]) || 0) + '%', m(p0[k[2]]), refs.map(function (r) { var b = pc(r[1], k[2]), a = pc(p0, k[2]); return b == null || a == null ? null : [r[0], Math.round((a - b) * 10) / 10, one(b) + '%']; }).filter(Boolean)]; }) };
  // the lowest ten of the branches that sold, only when the ranking above does not already show them all
  var act = sd.branches.filter(function (b) { return b.v > 0.004; });
  if (act.length > 12) out.low = { k: 'bars', low: 1, t: P.low, n: P.lowN + ': ' + act.length, items: act.slice(-Math.min(10, act.length - 1)).reverse().map(function (b) { return [nm(b.name), R(b.v)]; }) };
  // who moved most: whole days only, a day still open would make every branch look down
  var bsum = function (list) { var o2 = Object.create(null); list.forEach(function (e) { if (e.locationId) o2[e.locationId] = (o2[e.locationId] || 0) + entrySalesTotal_(e); }); return o2; };
  if (!now) {
    var a1 = bsum(cur), b1 = bsum(rng ? ents(o.prev) : on(waAddDays_(day, -7))), lab = rng ? [rng.label || '', rng.pLabel || ''] : [day.slice(8, 10) + '.' + day.slice(5, 7), waAddDays_(day, -7).slice(8, 10) + '.' + waAddDays_(day, -7).slice(5, 7)];
    var mv = Object.keys(b1).filter(function (id) { return b1[id] > 0.5 && (rng || a1[id] > 0.004); }).map(function (id) { return [nm(locN[id] || id), R(a1[id] || 0), R(b1[id])]; });
    var side = function (s) { return mv.filter(function (x) { return (x[1] - x[2]) * s > 0; }).sort(function (x, y) { return (y[1] - y[2] - x[1] + x[2]) * s; }).slice(0, 5); };
    if (side(1).length) out.up = { k: 'pairs', t: P.up, now: lab[0], before: lab[1], items: side(1) };
    if (side(-1).length) out.down = { k: 'pairs', t: P.down, now: lab[0], before: lab[1], items: side(-1) };
  }
  var mis = o.missing || [];
  if (mis.length) out.missing = { k: 'list', t: now ? P.miss : P.missY, items: mis.slice(0, mis.length > 12 ? 11 : 12).map(function (b) { return [nm(b.name || ''), nm(b.city || '')]; }).concat(mis.length > 12 ? [['+ ' + (mis.length - 11) + ' ' + P.more, '']] : []) };
  // expenses and other collections, each by branch, by type, and against the days before
  var rank = function (list, amt, key) {
    var o3 = Object.create(null); list.forEach(function (e) { var v = Number(e[amt] || 0); if (v > 0.004) { var k = key(e); o3[k] = (o3[k] || 0) + v; } });
    return Object.keys(o3).map(function (k) { return [k, R2(o3[k])]; }).sort(function (a, b) { return b[1] - a[1]; });
  };
  var sum = function (list, amt) { return R2(list.reduce(function (t, e) { return t + Number(e[amt] || 0); }, 0)); };
  var brOf = function (e) { return nm(locN[e.locationId] || e.locationId || ''); };
  var sec = function (amt, idk, tB, tT, nT) {
    var tot = sum(cur, amt), b = rank(cur, amt, brOf), t = rank(cur, amt, function (e) { return nm(items[e[idk]] || P.noType); });
    var note = P.tot + ' ' + m(tot) + ' - ' + one(tot / sd.gross * 100) + PCT + ' ' + P.ofS + (rng ? '' : ' - ' + P.avg7 + ' ' + m(sum(week, amt) / 7));
    return { tot: tot, b: b, t: t, bB: b.length ? { k: 'bars', t: tB, n: note, all: tot, items: b.slice(0, 10) } : null, bT: t.length ? { k: 'bars', t: tT, n: nT || '', all: tot, items: t.slice(0, 10) } : null };
  };
  var ex = sec('expenseAmount', 'expenseItemId', P.exB, P.exT), ot = sec('otherCash', 'otherCashItemId', P.otB, P.otT, P.otN);
  out.exB = ex.bB; out.exT = ex.bT; out.otB = ot.bB; out.otT = ot.bT;
  var big = cur.filter(function (e) { return Number(e.expenseAmount || 0) > 0.004; }).sort(function (a, b) { return Number(b.expenseAmount) - Number(a.expenseAmount); }).slice(0, 5);
  if (big.length > 1) out.exL = { k: 'list', t: P.exL, items: big.map(function (e) { return [nm(items[e.expenseItemId] || P.noType) + ' - ' + brOf(e), m(e.expenseAmount), String(e.expenseReason || '')]; }) };
  // the front page: one headline, then the day in short stories
  var c0 = o.prev && o.prev.gross > 0.004 ? (sd.gross - o.prev.gross) / o.prev.gross * 100 : null, S = [], add = function (k, l, t) { S.push([k, l, t]); };
  var hl = now ? P.hSo : c0 == null || Math.abs(c0) < 0.05 ? P.hFlat : c0 > 0 ? P.hUp : P.hDown;
  var avgP = rng ? null : pc(refs[1][1], 1), dP = avgP == null ? 0 : Math.round((pc(p0, 1) - avgP) * 10) / 10;
  add('card', P.kPay, fill_(P.pay, { c: one(pc(p0, 0) || 0) + PCT, o: one(pc(p0, 1) || 0) + PCT }) + (dP ? ' ' + fill_(dP > 0 ? P.payUp : P.payDown, { d: one(Math.abs(dP)) }) : ''));
  if (act.length > 1) add('sales', P.kTop, fill_(P.top, { b: nm(act[0].name), v: m(act[0].v), p: one(act[0].v / sd.gross * 100) + PCT }));
  if (act.length > 3) add('store', P.kLow, fill_(P.lowS, { b: nm(act[act.length - 1].name), v: m(act[act.length - 1].v) }));
  if (sd.products && sd.products.length) add('box', P.kProd, fill_(P.pr, { t: sd.products[0].name, n: String(waAiR2_(sd.products[0].units)) }));
  add('receipt', P.kEx, ex.tot > 0.004 ? fill_(P.ex, { v: m(ex.tot), t: ex.t[0][0], b: ex.b[0][0] }) : P.ex0);
  add('wallet', P.kOt, ot.tot > 0.004 ? fill_(P.ot, { v: m(ot.tot), b: ot.b[0][0] }) : P.ot0);
  if (mis.length) add('bell', P.kMiss, fill_(P.ms, { n: String(mis.length), b: mis.slice(0, 3).map(function (b) { return nm(b.name || ''); }).join(lang === 'en' ? ', ' : '، ') + (mis.length > 3 ? fill_(P.msK, { k: String(mis.length - 3) }) : '') }));
  out.lead = { k: 'lead', name: P.name, date: X.days[new Date(day + 'T12:00:00Z').getUTCDay()] + '  ' + waDayShort_(day), h: fill_(hl, { v: m(sd.gross), p: one(Math.abs(c0 || 0)) + PCT }), kick: rng ? rng.label || '' : P.kSales, span: rng ? waDayShort_(rng.from) + ' – ' + waDayShort_(rng.to) : waDayShort_(day), items: S };
  return out;
}
// the picture's blocks and the paper's own, laid out as a newspaper: the front page, then a section for each subject
function waPaperPage_(page, news, lang) {
  if (!page || !page.b || !news) return page;
  var P = WA_PAPER_[lang] || WA_PAPER_.en, S = { front: [], money: [], branch: [], prod: [], comp: [], trend: [], col: [] };
  var T = WA_T_[lang] || WA_T_.en, X = WA_VIDX_[lang] || WA_VIDX_.en, Q = (WA_LG_[lang] || WA_LG_.en).qtyH, colT = [T.fColBy, T.fBrRem, X.weekC, X.mweekC, X.heatC, X.heatK, X.calC].filter(Boolean), colW = String(T.colH || '').replace(/[:：]\s*$/, '');
  page.b.forEach(function (b) {
    if (!b) return;
    var k = b.k, t = String(b.t || '');
    if (colT.indexOf(t) >= 0 || (colW && t.indexOf(colW + ' · ') === 0)) S.col.push(b);
    else if (k === 'hero' || k === 'tiles') S.front.push(b);
    else if (k === 'eq' || (k === 'stack' && b.pay)) S.money.push(b);
    else if (k === 'stack' || k === 'list') S.col.push(b);
    else if (k === 'bars') (b.q ? S.prod : S.branch).push(b);
    else if (k === 'heat') S.branch.push(b);
    else if (k === 'pairs') (t.indexOf(Q) >= 0 ? S.prod : S.comp).push(b);
    else if (k === 'gbars' || k === 'periods') S.comp.push(b);
    else S.trend.push(b);
  });
  var heat = S.branch.filter(function (b) { return b.k === 'heat'; }), rank = S.branch.filter(function (b) { return b.k !== 'heat'; }), B = [news.lead].concat(S.front), n = 0;
  var sec = function (t, list) { list = list.filter(Boolean); if (list.length) { B.push({ k: 'section', t: t, no: ++n }); B = B.concat(list); } };
  sec(P.sMoney, [news.share].concat(S.money));
  // the ranking shows twelve; its percentages are of all sales, as in the front page's story
  rank = rank.map(function (b, i) { return i ? b : Object.assign({}, b, { all: news.gross }); });
  sec(P.sBranch, rank.concat([news.low, news.up, news.down, news.missing], heat));
  sec(P.sSpend, [news.exB, news.exT, news.exL, news.otB, news.otT]);
  sec(P.sProd, S.prod); sec(P.sComp, S.comp); sec(P.sTrend, S.trend); sec(P.sCol, S.col);
  return { page: 1, paper: 1, lang: page.lang, title: page.title, sub: page.sub, unit: page.unit, foot: page.foot, b: B };
}
// ---- the cars (2026-12-27, the owner): the ten that refilled most, the ten that refilled least, and every car under 100 ----
var WA_CARS_MIN_ = 100;
var WA_CARS_T_ = {
  ar: { s: 'السيارات', top: 'أعلى {n} سيارات في تبديل الأسطوانات', all: 'السيارات حسب تبديل الأسطوانات', low: 'أقل {n} سيارات في تبديل الأسطوانات', note: '{c} سيارة باعت {q} أسطوانة، بمتوسط {a} للسيارة', nLow: 'من السيارات التي باعت: {c}',
    un: 'سيارات باعت أقل من {m} أسطوانة', nUn: '{k} من {c} سيارة باعت، من الأقل إلى الأكثر', idle: 'سيارات لم تبدل أي أسطوانة', nIdle: 'نشطة في أودو ولا يوجد لها تبديل في هذا اليوم: {k}', now: 'حتى الآن', k: 'السيارات',
    st: '{b} في الصدارة بعدد {q} أسطوانة، و{k} من {c} سيارة باعت أقل من {m}.', st0: '{b} في الصدارة بعدد {q} أسطوانة.', err: 'تعذر الوصول إلى أودو وقت إعداد الصحيفة' },
  en: { s: 'Cars', top: 'Top {n} cars by cylinder refills', all: 'Cars by cylinder refills', low: 'The {n} cars with the fewest refills', note: '{c} cars sold {q} cylinders, {a} per car on average', nLow: 'Of the cars that sold: {c}',
    un: 'Cars that sold fewer than {m} cylinders', nUn: '{k} of the {c} cars that sold, lowest first', idle: 'Cars with no refills', nIdle: 'Active in Odoo with no refills this day: {k}', now: 'so far', k: 'Cars',
    st: '{b} led with {q} cylinders. {k} of {c} cars sold fewer than {m}.', st0: '{b} led with {q} cylinders.', err: 'Odoo could not be reached' },
  ur: { s: 'گاڑیاں', top: 'سلنڈر تبدیلی میں سرفہرست {n} گاڑیاں', all: 'گاڑیاں بلحاظ سلنڈر تبدیلی', low: 'سب سے کم تبدیلی والی {n} گاڑیاں', note: '{c} گاڑیوں نے {q} سلنڈر بیچے، اوسط {a} فی گاڑی', nLow: 'جن گاڑیوں نے فروخت کی: {c}',
    un: '{m} سے کم سلنڈر بیچنے والی گاڑیاں', nUn: 'فروخت کرنے والی {c} میں سے {k} گاڑیاں، کم سے زیادہ', idle: 'بغیر تبدیلی والی گاڑیاں', nIdle: 'اوڈو میں فعال، اس دن کوئی تبدیلی نہیں: {k}', now: 'اب تک', k: 'گاڑیاں',
    st: '{b} {q} سلنڈر کے ساتھ سرفہرست۔ {c} میں سے {k} گاڑیوں نے {m} سے کم بیچے۔', st0: '{b} {q} سلنڈر کے ساتھ سرفہرست۔', err: 'اوڈو تک رسائی نہیں ہو سکی' }
};
// Called by the server just before it draws the PDF, never inside a chat reply: Odoo may take seconds. e: {userId, day,
// place?, spec}. Back: {ok, spec} with the section added; without it when Odoo is not set up or the reader has no cars.
// Company-wide readers see every car, an area or branch manager the cars of his branches only, anyone else none.
function waPaperAddCars_(e) {
  var u = getById_(SHEETS.USERS, e && e.userId), spec = JSON.parse(JSON.stringify(e && e.spec || {}));   // a copy: this run can be replayed
  if (!u || u.active === false || !spec.b || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.day || ''))) return { ok: false, error: 'invalid_input', spec: spec };
  var wide = isCompanyWide_(u.role);
  if (!wide && u.role !== 'cluster_manager' && u.role !== 'store_manager') return { ok: true, spec: spec };
  var lang = spec.lang, C = WA_CARS_T_[lang] || WA_CARS_T_.en, P = WA_PAPER_[lang] || WA_PAPER_.en, blocks = [], now = e.day === todayRiyadh_(), d;
  try { d = odooCarDay_(e.day); } catch (err) { if (err && err.replay) throw err; d = { ok: false, error: 'odoo_unreachable' }; }
  if (d.off) return { ok: true, spec: spec };
  if (!d.ok) blocks = [{ k: 'list', t: C.s, items: [[C.err, '']] }];
  else {
    var inS = entriesScope_(u), locs = odooById_(readSheetRO_(SHEETS.LOCATIONS)), pl = e.place || {}, nmC = Object.create(null);
    var mine = function (x) {
      var l = x.lid ? locs[x.lid] : null;
      if (!wide && !(l && inS({ id: '', locationId: l.id }))) return false;
      return !(pl.locationId && x.lid !== pl.locationId) && !(pl.city && !(l && l.city === pl.city)) && !(pl.clusterId && !(l && l.clusterId === pl.clusterId));
    };
    var nm = function (x) { if (!(x.place in nmC)) nmC[x.place] = waTrName_(x.place, lang) || x.place; return plateIn_(x, lang) + (nmC[x.place] ? ' - ' + nmC[x.place] : ''); };
    var cars = d.cars.filter(mine), idle = d.idle.filter(mine), n = cars.length, tot = cars.reduce(function (s, x) { return s + x.q; }, 0), row = function (x) { return [nm(x), x.q]; };
    var q = function (v) { return Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 }); };
    if (!n && !(idle.length && !now)) return { ok: true, spec: spec };
    var under = now ? [] : cars.filter(function (x) { return x.q < WA_CARS_MIN_; }).reverse(), nT = Math.min(10, n), nL = Math.min(10, n - nT);
    if (n) blocks.push({ k: 'bars', car: 1, q: 1, all: tot, t: n > 10 ? fill_(C.top, { n: nT }) : C.all, n: fill_(C.note, { c: n, q: q(tot), a: q(tot / n) }) + (now ? ' - ' + C.now : ''), items: cars.slice(0, nT).map(row) });
    if (nL) blocks.push({ k: 'bars', car: 1, q: 1, low: 1, t: fill_(C.low, { n: nL }), n: fill_(C.nLow, { c: n }) + (now ? ' - ' + C.now : ''), items: cars.slice(-nL).reverse().map(row) });
    // a page is cut only between cards, so a long list goes in cards of sixty
    var cells = function (t, note, list) { for (var i = 0; i < list.length; i += 60) blocks.push({ k: 'cells', t: t + (list.length > 60 ? ' - ' + (i / 60 + 1) : ''), n: note, items: list.slice(i, i + 60) }); };
    cells(fill_(C.un, { m: WA_CARS_MIN_ }), fill_(C.nUn, { k: under.length, c: n }), under.map(row));
    if (!now) cells(C.idle, fill_(C.nIdle, { k: idle.length }), idle.map(function (x) { return [nm(x), '']; }));
    var lead = spec.b[0];
    if (n && lead && lead.k === 'lead' && lead.items) lead.items.splice(Math.min(3, lead.items.length), 0, ['truck', C.k, fill_(now ? C.st0 : C.st, { b: nm(cars[0]), q: q(cars[0].q), k: under.length, c: n, m: WA_CARS_MIN_ })]);
  }
  // after the branches, and the sections numbered again
  var at = -1; spec.b.forEach(function (b, i) { if (at < 0 && b.k === 'section' && b.t !== P.sMoney && b.t !== P.sBranch) at = i; });
  spec.b.splice.apply(spec.b, [at < 0 ? spec.b.length : at, 0, { k: 'section', t: C.s, no: 0 }].concat(blocks));
  var no = 0; spec.b.forEach(function (b) { if (b.k === 'section') b.no = ++no; });
  return { ok: true, spec: spec, error: d.ok ? undefined : d.error };
}
// the cash equation's heading names the day its figures are of (2026-12-23: today's picture said yesterday's);
// a range has its period in the picture's own title
function waEqTitle_(T, day, rng) { return rng ? T.fEqP : day === todayRiyadh_() ? T.fEqT : day === yesterdayRiyadh_() ? T.fEq : T.fEqP; }
function waSalesDash_(user, T, lang, o) {
  var D = WA_DASH_[lang] || WA_DASH_.en, G = WA_LG_[lang] || WA_LG_.en, m = waMoney_, R = function (n) { return Math.round(Number(n || 0)); };
  var safe = function (f) { try { return f(); } catch (e) { return null; } };
  var sd = o.sd, prev = o.prev, place = o.place, day = o.day, rng = o.rng, B = [];
  var pct = prev && prev.gross > 0.004 ? (sd.gross - prev.gross) / prev.gross * 100 : null;
  var units = (sd.products || []).reduce(function (t, x) { return t + Number(x.units || 0); }, 0);
  // the last 30 days (a range: its own days), for the hero's line and the chart further down
  var tr = rng ? sd : safe(function () { return waSalesRange_(user, waAddDays_(day, -29), day, place); }), spark = [], bd = Object.create(null);
  ((tr && tr.rep && tr.rep.byDate) || []).forEach(function (r) { bd[String(r.date).slice(0, 10)] = Number(r.total || 0); });
  var sFrom = rng ? rng.from : waAddDays_(day, -29), sN = rng ? waDays_(rng.from, rng.to) : 30;
  // a year: one bar for each month that has sales, in the front line and in the chart, instead of 365 days
  var yM = Object.create(null), yK = [];
  if (rng && rng.year) { Object.keys(bd).sort().forEach(function (d) { var k = d.slice(0, 7); if (!(k in yM)) { yM[k] = 0; yK.push(k); } yM[k] += bd[d]; }); spark = yK.map(function (k) { return R(yM[k]); }); }
  else for (var si = 0; si < sN && si < 62; si++) spark.push(R(bd[waAddDays_(sFrom, si)]));
  var active = sd.branches.filter(function (b) { return b.v > 0.004; }).length;
  B.push({ k: 'hero', label: o.title, value: m(sd.gross), unit: T.sar, note: pct == null ? '' : Math.abs(pct).toFixed(1) + '% ' + (o.vs || T.vsPrev),
    dir: pct == null ? '' : pct >= 0 ? 'up' : 'down', side: [[D.net, m(sd.net)]], spark: spark, sparkLabel: rng ? '' : D.spark });
  var tiles = [[D.card, m(sd.dep), D.posNote, ''], [D.credit, m(sd.credit), '', '']];
  if (o.missing != null) tiles.push([D.br, String(sd.branches.length), T.of + ' ' + (sd.branches.length + o.missing) + (o.missing ? '   ' + o.missing + ' ' + T.fMiss : ''), o.missing ? 'down' : 'ok']);
  else tiles.push([D.br, String(active), '', '']);
  tiles.push([D.units, String(waAiR2_(units)), '', ''], [D.avg, m(active ? sd.gross / active : 0), '', ''],
    [D.cashShare, sd.gross > 0.004 ? Math.round(Math.max(0, sd.gross - sd.dep - sd.credit) / sd.gross * 100) + '%' : '0%', '', '']);
  B.push({ k: 'tiles', items: tiles });
  if (o.eq && o.eq.length) B.push({ k: 'eq', t: waEqTitle_(T, day, rng), rows: o.eq });
  // a range: its days; a day: the last week, month and quarter against the ones before them
  if (rng && rng.year) { if (yK.length) B.push({ k: 'cols', t: D.months, n: T.fTotal + '  ' + m(sd.gross), items: yK.map(function (k) { return [(WA_MONTHS_[lang] || WA_MONTHS_.en)[Number(k.slice(5, 7)) - 1], R(yM[k]), 0, k.slice(0, 4)]; }) }); }
  else if (rng) { (waSalesBlocks_(sd, T, lang) || []).forEach(function (b) { if (b.k === 'cols') B.push(b); }); }
  else {
    var per = (safe(function () { return waLastPeriods_(day, lang); }) || []).map(function (p) {
      var a = safe(function () { return waSalesRange_(user, p.from, p.to, place); }), b = safe(function () { return waSalesRange_(user, p.pFrom, p.pTo, place); });
      if (!a) return null;
      var u = a.products.reduce(function (t, x) { return t + x.units; }, 0), best = a.branches.filter(function (x) { return x.v > 0.004; }).sort(function (x, y) { return y.v - x.v; })[0];
      var pg = b ? b.gross : 0, c = pg > 0.004 ? (a.gross - pg) / pg * 100 : null, LB = { w: T.fLW, m: T.fLM, q: T.fLQ };
      return { l: LB[p.k], d: p.name, v: R(a.gross), pv: R(pg), c: c == null ? null : Math.round(c * 10) / 10,
        rows: [[T.fDaily, m(a.gross / waDays_(p.from, p.to))], [T.fNet, m(a.net)], [T.fUnits, String(waAiR2_(u))]].concat(best && a.branches.length > 1 ? [[T.fBestBr, waTrName_(best.name, lang)]] : []) };
    }).filter(function (x) { return x && (x.v > 0 || x.pv > 0); });
    if (per.length) B.push({ k: 'periods', t: T.fPer, n: T.fPerN, cur: T.fTotal, prev: T.fPrevP, none: T.fNoPrev, items: per });
    if (tr) {
      var bd = Object.create(null), items = [], tot = 0;
      (tr.rep.byDate || []).forEach(function (r) { bd[String(r.date).slice(0, 10)] = Number(r.total || 0); });
      for (var i = 29; i >= 0; i--) { var d = waAddDays_(day, -i); tot += bd[d] || 0; items.push([d.slice(8, 10) + '.' + d.slice(5, 7), R(bd[d])]); }
      if (tot > 0.004) B.push({ k: 'cols', t: D.trend, n: T.fTotal + '  ' + m(tot) + '      ' + T.fAvg + '  ' + m(tot / 30), items: items,
        cal: { t: (WA_VIDX_[lang] || WA_VIDX_.en).cal, d0: waAddDays_(day, -29), wd: (WA_VIDX_[lang] || WA_VIDX_.en).wd } });
    }
  }
  var ml = rng && rng.year ? null : safe(function () { return waMonthlyLines_(user, T, lang, 12, place); });
  if (ml && ml.rows && ml.rows.length > 1) {
    var mn = WA_MONTHS_[lang] || WA_MONTHS_.en, hasPart = ml.rows.some(function (r) { return r.s.partial; });
    B.push({ k: 'cols', t: D.months, n: T.fTotal + '  ' + m(ml.gross) + (ml.best ? '      ' + T.fBest + '  ' + waMonthName_(ml.best.s.ym, lang) : ''),
      p: hasPart ? T.fPartial : '', items: ml.rows.map(function (r) { return [mn[Number(r.s.ym.slice(5, 7)) - 1], R(r.gross), r.s.partial ? 1 : 0, r.s.ym.slice(0, 4)]; }) });
  }
  var br = sd.branches.filter(function (b) { return b.v > 0.004; }).slice(0, 12);
  if (br.length > 1) B.push({ k: 'bars', t: D.top, items: br.map(function (b) { return [waTrName_(b.name, lang), R(b.v)]; }) });
  if (sd.products && sd.products.length) B.push({ k: 'bars', t: D.prod, q: 1, items: sd.products.slice(0, 10).map(function (p) { return [p.name, waAiR2_(p.units)]; }) });
  var col = safe(function () { return waCollectLines_(user, T, lang, rng || { from: day, to: day, label: '', pLabel: '' }, place); });
  if (col && col.total > 0.004) {
    var parts = [['dep', T.cDep, R(col.dep)]].concat((col.stages || []).map(function (x) { return [x[0][0], x[0][1], R(x[2])]; })).filter(function (x) { return x[2] > 0; });
    B.push({ k: 'stack', t: D.col, parts: parts, rows: [[T.cSent, m(col.total)], [T.cDep, m(col.dep)], [T.cRem, m(col.rem)]] });
  }
  var hm = Utilities.formatDate(new Date(), 'Asia/Riyadh', 'HH:mm');
  var vid = safe(function () { var x = waVideoData_(sd, lang); if (x && !rng) { var w = safe(function () { return waVideoWeek_(user, day, place, sd, lang); }); if (w) for (var k in w) x[k] = w[k]; } return x; });
  // a range (this month, last month) gets the same analysis as a day (2026-12-16, the owner: "still many data and
  // analysis missed"): the period against the one before, line by line and product by product, then the weeks of
  // its month against the month before, and the branch heat maps of its last days
  if (vid && rng) {
    var w2 = safe(function () { return waVideoWeek_(user, rng.to, place, safe(function () { return waSalesDay_(user, rng.to, place); }) || sd, lang); });
    if (w2 && w2.mweek && !rng.year && rng.to < waAddDays_(todayRiyadh_(), -1)) { w2.mweek.t = (rng.label || o.title) + ' ↔ ' + (rng.pLabel || '') ; w2.mweek.now = rng.label || w2.mweek.now; w2.mweek.before = rng.pLabel || w2.mweek.before; }
    if (w2) ['mweek', 'heat', 'heat2'].concat(rng.to >= waAddDays_(todayRiyadh_(), -1) ? ['week'] : []).forEach(function (k) { if (w2[k]) vid[k] = w2[k]; });
    if (prev && (prev.gross > 0.004 || (sd.gross > 0.004 && !rng.year))) {
      var V2 = WA_CMPV_[lang] || WA_CMPV_.en, X2 = WA_VIDX_[lang] || WA_VIDX_.en;
      var un2 = function (x) { return (x.products || []).reduce(function (t, y) { return t + Number(y.units || 0); }, 0); };
      var sl2 = function (x) { return (x.branches || []).filter(function (y) { return y.v > 0.004; }).length; };
      var cash2 = function (x) { return Math.max(0, x.gross - x.dep - x.credit); };
      var nl = rng.label || o.title, bl = rng.pLabel || (o.vs || T.vsPrev), pt = nl + ' ↔ ' + bl;
      vid.dow = { t: pt, now: nl, before: bl, items: [[V2.sales, R(sd.gross), R(prev.gross)], [X2.cashS, R(cash2(sd)), R(cash2(prev))], [V2.card, R(sd.dep), R(prev.dep)],
        [V2.credit, R(sd.credit), R(prev.credit)], [V2.net, R(sd.net), R(prev.net)], [V2.units, R(un2(sd)), R(un2(prev))], [V2.br, sl2(sd), sl2(prev)]] };
      var pb2 = Object.create(null); (prev.products || []).forEach(function (x) { pb2[x.name] = x.units; });
      if ((sd.products || []).length) vid.dowProd = { t: pt + ' · ' + (WA_LG_[lang] || WA_LG_.en).qtyH, now: nl, before: bl,
        items: sd.products.slice(0, 8).map(function (x) { return [x.name, R(x.units), R(pb2[x.name] || 0)]; }) };
    }
  }
  waAddAnalysis_(B, vid, lang);
  // the PDF's extra pages, handed back apart: the picture's link must not carry them
  if (o.out) o.out.news = safe(function () { return waPaperNews_(lang, { sd: sd, tr: tr, prev: prev, day: day, rng: rng, missing: o.missingRows }); });
  if (o.out && o.out.news && place) o.out.news.place = { city: place.city, locationId: place.locationId, clusterId: place.clusterId };
  return { page: 1, lang: lang, title: o.title, sub: o.sub, unit: T.sar, foot: fill_(T.fAsOf, { time: hm }), b: B, vid: vid };
}
// what the report video shows beyond the page: quantities by product, sales by city, the best and the worst ten branches
var WA_VIDX_ = {
  ar: { pay: 'كيف دُفعت المبيعات', cash: 'نقداً', pos: 'الشبكة POS (للبنك مباشرة)', credit: 'آجل', dow: 'أمس مقابل نفس اليوم من الأسبوع الماضي', week: 'هذا الأسبوع مقابل الأسبوع الماضي، يوماً بيوم',
    thisW: 'هذا الأسبوع', lastW: 'الأسبوع الماضي', cashS: 'المبيعات النقدية', mweek: 'هذا الشهر مقابل الشهر الماضي، أسبوعاً بأسبوع', dowT: 'اليوم مقابل نفس اليوم من الأسبوع الماضي', heatP: 'خريطة حرارية: ما ينتظر، حسب الفرع ويوم بدايته', heatPK: 'خريطة حرارية: ما ينتظر، حسب النوع ويوم بدايته', older: 'أقدم', bestDay: 'أقوى يوم في الأسبوع في المتوسط:', totW: 'الإجمالي', cSent: 'التحصيل المرسل', cBank: 'المودع في البنك', cOpen: 'لم يودع بعد', cReq: 'الطلبات', cAvg: 'متوسط الطلب', cBr: 'فروع أرسلت', cShort: 'العجز', heatC: 'خريطة حرارية: التحصيل المرسل حسب الفرع (آخر 14 يوماً)', heatK: 'خريطة حرارية: التحصيل حسب المحصّل (آخر 14 يوماً)', weekC: 'التحصيل: هذا الأسبوع مقابل الأسبوع الماضي، يوماً بيوم', mweekC: 'التحصيل: هذا الشهر مقابل الشهر الماضي، أسبوعاً بأسبوع', wk: 'الأسبوع', heat: 'خريطة حرارية: الفروع يوماً بيوم (آخر 14 يوماً)', cal: 'خريطة حرارية: المبيعات حسب أيام الأسبوع', calC: 'خريطة حرارية: التحصيل حسب أيام الأسبوع', wd: ['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'], days: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'] },
  en: { pay: 'How the sales were paid', cash: 'Cash', pos: 'POS (straight to the bank)', credit: 'Credit', dow: 'Yesterday vs the same day last week', week: 'This week vs last week, day by day',
    thisW: 'This week', lastW: 'Last week', cashS: 'Cash sales', mweek: 'This month vs last month, week by week', dowT: 'Today vs the same day last week', heatP: 'Heat map: what is waiting, by branch and the day it started', heatPK: 'Heat map: what is waiting, by type and the day it started', older: 'Older', bestDay: 'Strongest weekday on average:', totW: 'Total', cSent: 'Collections sent', cBank: 'Banked', cOpen: 'Not banked yet', cReq: 'Requests', cAvg: 'Average per request', cBr: 'Branches sending', cShort: 'Shortfall', heatC: 'Heat map: collections sent by branch (last 14 days)', heatK: 'Heat map: collections by collector (last 14 days)', weekC: 'Collections: this week vs last week, day by day', mweekC: 'Collections: this month vs last month, week by week', wk: 'Week', heat: 'Heat map: branches day by day (last 14 days)', cal: 'Heat map: sales by day of the week', calC: 'Heat map: collections by day of the week', wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] },
  ur: { pay: 'فروخت کی ادائیگی کیسے ہوئی', cash: 'نقد', pos: 'کارڈ (POS)، سیدھا بینک میں', credit: 'ادھار', dow: 'کل بمقابلہ پچھلے ہفتے کا یہی دن', week: 'یہ ہفتہ بمقابلہ پچھلا ہفتہ، دن بہ دن',
    thisW: 'یہ ہفتہ', lastW: 'پچھلا ہفتہ', cashS: 'نقد فروخت', mweek: 'یہ مہینہ بمقابلہ پچھلا مہینہ، ہفتہ بہ ہفتہ', dowT: 'آج بمقابلہ پچھلے ہفتے کا یہی دن', heatP: 'ہیٹ میپ: زیر التوا، برانچ اور شروع ہونے کے دن کے لحاظ سے', heatPK: 'ہیٹ میپ: زیر التوا، قسم اور شروع ہونے کے دن کے لحاظ سے', older: 'پرانا', bestDay: 'اوسطاً سب سے مضبوط دن:', totW: 'کل', cSent: 'بھیجی گئی وصولی', cBank: 'بینک میں جمع', cOpen: 'ابھی جمع نہیں', cReq: 'درخواستیں', cAvg: 'فی درخواست اوسط', cBr: 'بھیجنے والی برانچیں', cShort: 'کمی', heatC: 'ہیٹ میپ: برانچ کے لحاظ سے بھیجی گئی وصولی (آخری 14 دن)', heatK: 'ہیٹ میپ: وصول کنندہ کے لحاظ سے وصولی (آخری 14 دن)', weekC: 'وصولی: یہ ہفتہ بمقابلہ پچھلا ہفتہ، دن بہ دن', mweekC: 'وصولی: یہ مہینہ بمقابلہ پچھلا مہینہ، ہفتہ بہ ہفتہ', wk: 'ہفتہ', heat: 'ہیٹ میپ: برانچیں دن بہ دن (آخری 14 دن)', cal: 'ہیٹ میپ: ہفتے کے دن کے لحاظ سے فروخت', calC: 'ہیٹ میپ: ہفتے کے دن کے لحاظ سے وصولی', wd: ['اتوار', 'پیر', 'منگل', 'بدھ', 'جمعرات', 'جمعہ', 'ہفتہ'], days: ['اتوار', 'پیر', 'منگل', 'بدھ', 'جمعرات', 'جمعہ', 'ہفتہ'] }
};
// one day against the same weekday a week before, and the week so far (Sunday on) against the same days of last week
function waVideoWeek_(user, day, place, sd, lang) {
  var X = WA_VIDX_[lang] || WA_VIDX_.en, V = WA_CMPV_[lang] || WA_CMPV_.en, R = function (n) { return Math.round(Number(n || 0)); };
  var units = function (x) { return (x.products || []).reduce(function (t, y) { return t + Number(y.units || 0); }, 0); };
  var sellers = function (x) { return (x.branches || []).filter(function (y) { return y.v > 0.004; }).length; };
  var out = {}, wd = waAddDays_(day, -7), sw = null;
  try { sw = waSalesDay_(user, wd, place); } catch (e) { sw = null; }
  if (sw) {
    var dn = X.days[new Date(day + 'T12:00:00Z').getUTCDay()], dt = day === todayRiyadh_() ? X.dowT : X.dow;
    out.dow = { t: dt, now: dn + ' ' + day.slice(8, 10) + '/' + day.slice(5, 7), before: dn + ' ' + wd.slice(8, 10) + '/' + wd.slice(5, 7),
      items: [[V.sales, R(sd.gross), R(sw.gross)], [X.cashS, R(Math.max(0, sd.gross - sd.dep - sd.credit)), R(Math.max(0, sw.gross - sw.dep - sw.credit))], [V.card, R(sd.dep), R(sw.dep)], [V.credit, R(sd.credit), R(sw.credit)],
        [V.net, R(sd.net), R(sw.net)], [V.units, R(units(sd)), R(units(sw))], [V.br, sellers(sd), sellers(sw)]] };
    var pb = Object.create(null); (sw.products || []).forEach(function (x) { pb[x.name] = x.units; });
    if ((sd.products || []).length) out.dowProd = { t: dt + ' · ' + (WA_LG_[lang] || WA_LG_.en).qtyH, now: out.dow.now, before: out.dow.before,
      items: sd.products.slice(0, 8).map(function (x) { return [x.name, R(x.units), R(pb[x.name] || 0)]; }) };
  }
  var dw = new Date(day + 'T12:00:00Z').getUTCDay(), start = waAddDays_(day, -dw), lStart = waAddDays_(start, -7);
  var a = null, b = null;
  try { a = waSalesRange_(user, start, day, place); b = waSalesRange_(user, lStart, waAddDays_(lStart, 6), place); } catch (e2) { a = b = null; }
  if (a && b) {
    var ma = Object.create(null), mb = Object.create(null);
    ((a.rep && a.rep.byDate) || []).forEach(function (r) { ma[String(r.date).slice(0, 10)] = Number(r.total || 0); });
    ((b.rep && b.rep.byDate) || []).forEach(function (r) { mb[String(r.date).slice(0, 10)] = Number(r.total || 0); });
    var items = [], ta = 0, tb = 0;
    for (var i = 0; i < 7; i++) {
      var d1 = waAddDays_(start, i), d0 = waAddDays_(lStart, i), has = i <= dw;
      if (has) { ta += ma[d1] || 0; tb += mb[d0] || 0; }
      items.push([X.days[i], has ? R(ma[d1]) : null, R(mb[d0])]);
    }
    out.week = { t: X.week, now: X.thisW, before: X.lastW, items: items, sumNow: R(ta), sumBefore: R(tb), lastFull: R(b.gross), range: X.days[0] + (dw ? ' - ' + X.days[dw] : '') };
  }
  // this month against last month, week by week (days 1-7, 8-14, 15-21, 22-28, 29 on); the running week
  // is set against the same days of last month only, so a part week never meets a whole one
  try {
    var ms = day.slice(0, 8) + '01', lmEnd = waAddDays_(ms, -1), lms = lmEnd.slice(0, 8) + '01', dn = Number(day.slice(8, 10)), ldim = Number(lmEnd.slice(8, 10));
    var cm = waSalesRange_(user, ms, day, place), lm = waSalesRange_(user, lms, lmEnd, place);
    if (cm && lm) {
      var mc = Object.create(null), ml = Object.create(null);
      ((cm.rep && cm.rep.byDate) || []).forEach(function (r) { mc[Number(String(r.date).slice(8, 10))] = Number(r.total || 0); });
      ((lm.rep && lm.rep.byDate) || []).forEach(function (r) { ml[Number(String(r.date).slice(8, 10))] = Number(r.total || 0); });
      var wks = [], sn = 0, sb = 0;
      for (var k = 0; k < 5; k++) {
        var a1 = 1 + 7 * k, a2 = k === 4 ? 31 : 7 * k + 7, cur = a1 <= dn, upTo = Math.min(a2, dn), nv = 0, bv = 0;
        if (a1 > Math.max(ldim, dn)) break;
        for (var dd = a1; dd <= a2; dd++) { if (cur && dd <= dn) nv += mc[dd] || 0; if (dd <= ldim && (!cur || dd <= upTo)) bv += ml[dd] || 0; }
        if (cur) { sn += nv; sb += bv; }
        wks.push([X.wk + ' ' + (k + 1) + ' (' + a1 + '-' + (cur ? upTo : Math.min(a2, ldim)) + ')', cur ? R(nv) : null, R(bv)]);
      }
      out.mweek = { t: X.mweek, now: waMonthName_(day.slice(0, 7), lang), before: waMonthName_(lmEnd.slice(0, 7), lang), items: wks, sumNow: R(sn), sumBefore: R(sb),
        range: '1-' + dn };
    }
  } catch (e3) { /* the month comparison is extra: a failure leaves the rest */ }
  // branches day by day over the last 14 days: the ten that sold most, one cell a day
  try {
    var h0 = waAddDays_(day, -13), hr = waSalesRange_(user, h0, day, place), grid = Object.create(null), names = Object.create(null);
    ((hr && hr.branches) || []).forEach(function (b) { names[b.id || b.locationId || ''] = b.name; });
    ((hr && hr.rep && hr.rep.byLocation) || []).forEach(function (b) { names[b.locationId] = b.name; });
    ((hr && hr.rep && hr.rep.entries) || []).forEach(function (e) {
      if (e.voided || !e.locationId) return;
      var gi = Math.round((new Date(String(e.date).slice(0, 10) + 'T12:00:00Z') - new Date(h0 + 'T12:00:00Z')) / 864e5);
      if (gi < 0 || gi > 13) return;
      var g = grid[e.locationId] || (grid[e.locationId] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); g[gi] += entrySalesTotal_(e);
    });
    var hrows = Object.keys(grid).map(function (id) { var g = grid[id]; return [waTrName_(names[id] || id, lang), g.map(R), R(g.reduce(function (t, v) { return t + v; }, 0))]; })
      .sort(function (p, q) { return q[2] - p[2]; }).slice(0, 10);
    var hdays = []; for (var hi = 0; hi < 14; hi++) { var hd = waAddDays_(h0, hi); hdays.push([X.wd[new Date(hd + 'T12:00:00Z').getUTCDay()], hd.slice(8, 10)]); }
    if (hrows.length) out.heat = { t: X.heat, days: hdays, rows: hrows };
  } catch (e4) { /* extra too */ }
  out.pay = { t: X.pay, parts: [['cash', X.cash, R(Math.max(0, sd.gross - sd.dep - sd.credit))], ['pos', X.pos, R(sd.dep)], ['credit', X.credit, R(sd.credit)]].filter(function (x) { return x[2] > 0; }),
    rows: [] };
  return out;
}
function waVideoData_(sd, lang) {
  var R = function (n) { return Math.round(Number(n || 0)); }, act = sd.branches.filter(function (b) { return b.v > 0.004; });
  var cities = Object.create(null);
  act.forEach(function (b) { var c = waTrName_(b.city || '', lang) || '—'; (cities[c] = cities[c] || { v: 0, n: 0 }); cities[c].v += b.v; cities[c].n++; });
  var best = act.slice(0, 10), worst = act.length > 10 ? act.slice(Math.max(10, act.length - 10)).reverse() : [];
  var row = function (b) { return [waTrName_(b.name, lang), R(b.v), waTrName_(b.city || '', lang)]; };
  return { units: waAiR2_((sd.products || []).reduce(function (t, x) { return t + x.units; }, 0)),
    prod: (sd.products || []).slice(0, 8).map(function (p) { return [p.name, waAiR2_(p.units), R(p.amount)]; }), prodN: (sd.products || []).length,
    cities: Object.keys(cities).map(function (c) { return [c, R(cities[c].v), cities[c].n]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 8),
    best: best.map(row), worst: worst.map(row), active: act.length, idle: sd.branches.length - act.length };
}
function waSalesBlocks_(sd, T, lang) {
  var P = WA_PG_[lang] || WA_PG_.en, R = function (n) { return Math.round(Number(n || 0)); }, B = [];
  if (sd && sd.rep && sd.rep.byDate && sd.rep.byDate.length > 1) {
    B.push({ k: 'cols', t: P.days, items: sd.rep.byDate.slice().sort(function (a, b) { return String(a.date) < String(b.date) ? -1 : 1; })
      .map(function (r) { var d = String(r.date).slice(0, 10); return [d.slice(8, 10) + '.' + d.slice(5, 7), R(r.total)]; }) });
  }
  var br = ((sd && sd.branches) || []).filter(function (b) { return b.v > 0.004; }).slice(0, 12);
  if (br.length > 1) B.push({ k: 'bars', t: P.top, items: br.map(function (b) { return [waTrName_(b.name, lang), R(b.v)]; }) });
  if (sd && sd.products && sd.products.length) B.push({ k: 'bars', t: P.prod, q: 1, items: sd.products.slice(0, 10).map(function (p) { return [p.name, waAiR2_(p.units)]; }) });
  return B;
}
// Collections and cash as full dashboards (the owner, 2026-12-14: "do the same full dashboard for cash and collections")
var WA_CDASH_ = {
  ar: { tSent: 'المرسل', tDep: 'المودع', tOpen: 'غير مودع (الكل)', holders: 'محصلون معهم نقد', rate: 'نسبة الإيداع', banked: 'مودع', reqs: 'طلبات', short: 'العجز', sent30: 'التحصيل المرسل آخر 30 يوماً', ages: 'النقد غير المودع حسب العمر', a: ['يوم أو أقل', '٢-٣ أيام', '٤-٧ أيام', 'أكثر من أسبوع'], spark: 'آخر 30 يوماً', toRec: 'بانتظار استلامي', got: 'استلمت اليوم', depT: 'أودعت اليوم', disp: 'خلافات', notDep: 'غير مودع في الشركة' },
  en: { tSent: 'Sent', tDep: 'Banked', tOpen: 'Not banked, all', rate: 'Banked rate', banked: 'banked', reqs: 'requests', holders: 'Holding cash', short: 'Shortfall', sent30: 'Collections sent, last 30 days', ages: 'Cash not banked, by age', a: ['1 day or less', '2-3 days', '4-7 days', 'Over a week'], spark: 'Last 30 days', toRec: 'Waiting for me', got: 'Received today', depT: 'Banked today', disp: 'Disputes', notDep: 'Not banked, company' },
  ur: { tSent: 'بھیجی گئی', tDep: 'جمع شدہ', tOpen: 'غیر جمع، کل', rate: 'جمع کی شرح', banked: 'جمع', reqs: 'درخواستیں', holders: 'نقد والے', short: 'کمی', sent30: 'بھیجی گئی وصولی، آخری 30 دن', ages: 'غیر جمع شدہ نقد، عمر کے لحاظ سے', a: ['ایک دن یا کم', '2-3 دن', '4-7 دن', 'ایک ہفتے سے زیادہ'], spark: 'آخری 30 دن', toRec: 'میرا انتظار', got: 'آج وصول', depT: 'آج جمع', disp: 'تنازعات', notDep: 'کمپنی میں غیر جمع' } };
function waCollectSpark_(col) {
  var a = []; for (var i = 29; i >= 0; i--) a.push(Math.round(Number((col.days || {})[waAddDays_(col.to, -i)] || 0))); return a;
}
// the charts under a collections or cash dashboard: stages, 30 days, by collector, by branch, by age
function waCollectCharts_(col, T, lang) {
  var C = WA_CDASH_[lang] || WA_CDASH_.en, R = function (n) { return Math.round(Number(n || 0)); }, m = waMoney_, B = waCollectBlocks_(col, T);
  var sp = waCollectSpark_(col), tot = sp.reduce(function (t, v) { return t + v; }, 0);
  if (tot > 0) B.splice(1, 0, { k: 'cols', t: C.sent30, n: T.fTotal + '  ' + m(tot) + '      ' + T.fAvg + '  ' + m(tot / 30),
    items: sp.map(function (v, i) { var d = waAddDays_(col.to, i - 29); return [d.slice(8, 10) + '.' + d.slice(5, 7), v]; }),
    cal: { t: (WA_VIDX_[lang] || WA_VIDX_.en).calC, d0: waAddDays_(col.to, -29), wd: (WA_VIDX_[lang] || WA_VIDX_.en).wd } });
  if (col.open > 0.004) B.push({ k: 'bars', t: C.ages, n: T.cAllOpen + '  ' + m(col.open), items: col.ages.map(function (v, i) { return [C.a[i], R(v)]; }).filter(function (x) { return x[1] > 0; }) });
  return B;
}
function waCollectDash_(col, T, lang, title, sub) {
  var C = WA_CDASH_[lang] || WA_CDASH_.en, m = waMoney_, rate = col.total > 0.004 ? col.dep / col.total * 100 : null;
  var B = [{ k: 'hero', label: T.cRem, value: m(col.rem), unit: T.sar, note: rate == null ? '' : rate.toFixed(1) + '% ' + C.banked, dir: rate == null ? '' : rate >= 80 ? 'up' : 'down',
    side: [[T.cSent, m(col.total)], [T.cDep, m(col.dep)]], spark: waCollectSpark_(col), sparkLabel: C.spark }];
  B.push({ k: 'tiles', items: [[C.tSent, m(col.total), col.n + ' ' + C.reqs, ''], [C.tDep, m(col.dep), '', ''], [C.rate, rate == null ? '—' : rate.toFixed(1) + '%', '', rate == null ? '' : rate >= 80 ? 'up' : 'warn'],
    [C.tOpen, m(col.open), col.openN + ' ' + C.reqs, ''], [C.holders, String(col.holders), '', ''], [C.short, m(col.shortT), '', col.shortT > 0.004 ? 'down' : 'ok']] });
  waCollectCharts_(col, T, lang).forEach(function (b) { B.push(b); });
  var hm = Utilities.formatDate(new Date(), 'Asia/Riyadh', 'HH:mm');
  waAddAnalysis_(B, col.cv, lang);
  return { page: 1, lang: lang, title: title, sub: sub, unit: T.sar, foot: fill_(T.fAsOf, { time: hm }), b: B, cvid: col.cv || null };
}
// What is waiting on the person, as a full dashboard (the owner, 2026-12-14: "do the same full dashboard for pending")
var WA_PDASH_ = {
  ar: { h: 'ما ينتظرك', items: 'بنود', money: 'مبالغ معلقة', oldest: 'أقدم بند', d: 'يوم', hrs: 'ساعة', byKind: 'المبالغ حسب النوع', nKind: 'العدد حسب النوع', byBr: 'المبالغ المعلقة حسب الفرع', ages: 'منذ متى ينتظر', a: ['أقل من يوم', '١-٢ يوم', '٣-٧ أيام', 'أكثر من أسبوع'], none: 'لا شيء ينتظرك الآن' },
  en: { h: 'Waiting for you', items: 'items', money: 'Money waiting', oldest: 'Oldest item', d: 'days', hrs: 'hours', byKind: 'Amount by type', nKind: 'Count by type', byBr: 'Money waiting, by branch', ages: 'How long it has waited', a: ['Under a day', '1-2 days', '3-7 days', 'Over a week'], none: 'Nothing is waiting for you' },
  ur: { h: 'آپ کا انتظار', items: 'آئٹم', money: 'زیر التوا رقم', oldest: 'سب سے پرانا', d: 'دن', hrs: 'گھنٹے', byKind: 'قسم کے لحاظ سے رقم', nKind: 'قسم کے لحاظ سے تعداد', byBr: 'برانچ کے لحاظ سے زیر التوا رقم', ages: 'کب سے انتظار', a: ['ایک دن سے کم', '1-2 دن', '3-7 دن', 'ایک ہفتے سے زیادہ'], none: 'کچھ بھی انتظار میں نہیں' } };
function waPendDash_(items, order, by, T, lang, place) {
  var P = WA_PDASH_[lang] || WA_PDASH_.en, m = waMoney_, R = function (n) { return Math.round(Number(n || 0)); };
  var nAll = 0, amt = 0, now = Date.now(), oldest = 0, ages = [0, 0, 0, 0], br = Object.create(null), locs = Object.create(null);
  readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) { if (l && l.id) locs[l.id] = l; });
  items.forEach(function (it) {
    var n = Number(it.count || 0), a = Number(it.amount || 0); nAll += n; amt += a;
    var t = it.since ? new Date(it.since).getTime() : NaN, h = isNaN(t) ? 0 : Math.max(0, (now - t) / 3600000);
    if (h > oldest) oldest = h;
    ages[h < 24 ? 0 : h < 72 ? 1 : h < 192 ? 2 : 3] += n;
    if (a > 0.004 && it.locationId) { var nm = waTrName_((locs[it.locationId] || {}).name || '—', lang); br[nm] = (br[nm] || 0) + a; }
  });
  var oldTxt = oldest >= 48 ? Math.floor(oldest / 24) + ' ' + P.d : Math.round(oldest) + ' ' + P.hrs;
  var B = [{ k: 'hero', label: P.h + (place ? ' · ' + place.name : ''), value: String(nAll), unit: P.items, note: nAll ? P.oldest + ': ' + oldTxt : P.none,
    dir: nAll ? (oldest >= 72 ? 'down' : 'up') : 'up', side: [[P.money, m(amt)], [P.oldest, nAll ? oldTxt : '—']], spark: [] }];
  if (order.length) {
    B.push({ k: 'tiles', items: order.slice(0, 6).map(function (k) { var x = by[k];
      return [T.kinds[k] || k, String(x.count), x.amount > 0.004 ? m(x.amount) + ' ' + T.sar : '', x.count ? 'warn' : 'ok']; }) });
    var ka = order.filter(function (k) { return by[k].amount > 0.004; });
    if (ka.length) B.push({ k: 'bars', t: P.byKind, n: P.money + '  ' + m(amt), items: ka.sort(function (x, y) { return by[y].amount - by[x].amount; }).map(function (k) { return [T.kinds[k] || k, R(by[k].amount)]; }) });
    B.push({ k: 'bars', t: P.nKind, items: order.slice().sort(function (x, y) { return by[y].count - by[x].count; }).map(function (k) { return [T.kinds[k] || k, by[k].count]; }) });
    var bk = Object.keys(br).sort(function (x, y) { return br[y] - br[x]; }).slice(0, 8);
    if (bk.length > 1) B.push({ k: 'bars', t: P.byBr, items: bk.map(function (k) { return [k, R(br[k])]; }) });
    B.push({ k: 'bars', t: P.ages, items: ages.map(function (v, i) { return [P.a[i], v]; }).filter(function (x) { return x[1] > 0; }) });
  }
  // what waits, by the day it started: the last 14 days, and everything older in the first column (the owner, 2026-12-15)
  var cvid = null;
  try {
    var X = WA_VIDX_[lang] || WA_VIDX_.en, td = todayRiyadh_(), h0 = waAddDays_(td, -13), days = [[X.older, '']];
    for (var hi = 0; hi < 14; hi++) { var hd = waAddDays_(h0, hi); days.push([X.wd[new Date(hd + 'T12:00:00Z').getUTCDay()], hd.slice(8, 10)]); }
    var grid = function (keyOf) {
      var G = Object.create(null);
      items.forEach(function (it) {
        var key = keyOf(it), n = Number(it.count || 0); if (!key || !n) return;
        var sd = it.since ? Utilities.formatDate(new Date(it.since), 'Asia/Riyadh', 'yyyy-MM-dd') : td;
        var gi = Math.round((new Date(sd + 'T12:00:00Z') - new Date(h0 + 'T12:00:00Z')) / 864e5) + 1;
        gi = Math.max(0, Math.min(14, gi));
        (G[key] || (G[key] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))[gi] += n;
      });
      return Object.keys(G).map(function (k) { var v = G[k]; return [k, v, v.reduce(function (t, x) { return t + x; }, 0)]; })
        .sort(function (a, b) { return b[2] - a[2]; }).slice(0, 10);
    };
    var hb = grid(function (it) { return it.locationId ? waTrName_((locs[it.locationId] || {}).name || '—', lang) : ''; });
    var hk = grid(function (it) { return T.kinds[it.kind] || it.kind || ''; });
    cvid = {};
    if (hb.length > 1) cvid.heat = { t: X.heatP, days: days, rows: hb };
    if (hk.length) cvid[hb.length > 1 ? 'heat2' : 'heat'] = { t: X.heatPK, days: days, rows: hk };
  } catch (eH) { cvid = null; }
  waAddAnalysis_(B, cvid, lang);
  return { cvid: cvid, page: 1, lang: lang, title: P.h, sub: T.cardSub + ' · ' + waDayShort_(todayRiyadh_()), unit: '',
    foot: fill_(T.fAsOf, { time: Utilities.formatDate(new Date(), 'Asia/Riyadh', 'HH:mm') }), b: B };
}
function waCollectBlocks_(col, T) {
  var R = function (n) { return Math.round(Number(n || 0)); }, m = waMoney_, B = [];
  if (!col) return B;
  if (col.total > 0.004) {
    var parts = [['dep', T.cDep, R(col.dep)]].concat((col.stages || []).map(function (x) { return [x[0][0], x[0][1], R(x[2])]; })).filter(function (x) { return x[2] > 0; });
    B.push({ k: 'stack', t: T.fCol, parts: parts, rows: [[T.cSent, m(col.total)], [T.cDep, m(col.dep)], [T.cRem, m(col.rem)]] });
  }
  if (col.byCol && col.byCol.length) B.push({ k: 'bars', t: T.fColBy, n: T.cAllOpen + '  ' + m(col.open), items: col.byCol.map(function (x) { return [x[0], R(x[1])]; }) });
  if (col.byLoc && col.byLoc.length > 1) B.push({ k: 'bars', t: T.fBrRem, items: col.byLoc.map(function (x) { return [x[0], R(x[1])]; }) });
  return B;
}

// The answer, built only from the app's own scoped reads, called with this user. `out`, when given, gets
// `spec`: the same figures for the picture card (server/wa-card.mjs).
function waAnswer_(user, intent, out, text) {
  var lang = userLang_(user), T = waT_(lang), lines = [];
  out = out || {};
  var card = function (title, day, big, unit, bigLabel, rows, bar, eq) {
    out.spec = { lang: lang, title: waHeadPlain_(title), sub: T.cardSub + ' · ' + waDayShort_(day), big: big, unit: unit || '', bigLabel: bigLabel || '',
      rows: rows.filter(Boolean).slice(0, 4), bar: typeof bar === 'number' && isFinite(bar) ? bar : null };
    if (eq) out.spec.eq = eq;
  };
  var link = DEFAULT_APP_URL;
  resetExecMemo_();
  setActiveArea_(user, null);
  // the raw figures behind the words (waRender_), with the place they cover
  var raw = function (o, pl) {
    o.i = intent; o.oneBranch = !!(pl && pl.locationId);
    o.scope = pl ? pl.name : isCompanyWide_(user.role) ? T.scopeAll : user.role === 'cluster_manager' ? T.scopeArea : user.role === 'store_manager' ? T.scopeBranch : '';
    out.d = o;
  };
  try {
    if (intent === 'pending') {
      var pa = actionMyPendingActions_({}, user), by = Object.create(null), order = [];
      var pPlace = text ? waPlace_(user, text) : null, pLocs = null;
      if (pPlace) {
        pLocs = Object.create(null);
        readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) {
          if (l && l.id && (pPlace.locationId ? l.id === pPlace.locationId : pPlace.clusterId ? l.clusterId === pPlace.clusterId : l.city === pPlace.city)) pLocs[l.id] = 1;
        });
      }
      ((pa && pa.items) || []).filter(function (it) { return !pLocs || (it.locationId && pLocs[it.locationId]); }).forEach(function (it) {
        if (!by[it.kind]) { by[it.kind] = { count: 0, amount: 0 }; order.push(it.kind); }
        by[it.kind].count += Number(it.count || 0); by[it.kind].amount += Number(it.amount || 0);
      });
      var pItems = ((pa && pa.items) || []).filter(function (it) { return !pLocs || (it.locationId && pLocs[it.locationId]); });
      if (pPlace) lines.push('📍 *' + pPlace.name + '*', '');
      if (!order.length) lines.push(T.pending0);
      else {
        lines.push('*' + String(T.pendingH).replace(/[:：]\s*$/, '') + '*', '');
        order.forEach(function (k) { var x = by[k]; lines.push('• ' + (T.kinds[k] || k) + ': ' + x.count + (x.amount > 0.004 ? ' — ' + waMoney_(x.amount) + ' ' + T.sar : '')); });
      }
      raw({ by: by, order: order }, pPlace); if (!pPlace) out.d.scope = '';
      var nAll = order.reduce(function (s2, k) { return s2 + by[k].count; }, 0);
      card(T.pendingH, todayRiyadh_(), String(nAll), '', order.length ? T.sPending : waHeadPlain_(T.pending0),
        order.slice(0, 4).map(function (k) { return [T.kinds[k] || k, String(by[k].count)]; }));
      try { out.page = waPendDash_(pItems, order, by, T, lang, pPlace); } catch (ePD) { out.page = null; }
      out.extra = [{ k: 'list', t: T.fPend, items: order.length ? order.map(function (k) { var x = by[k]; return [T.kinds[k] || k, String(x.count), x.amount > 0.004 ? waMoney_(x.amount) + ' ' + T.sar : '']; }) : [[T.fNoPend, '']] }];
      lines.push(fill_(T.more, { link: link }));
    } else if (intent === 'cash') {
      var d = actionDashboard_({}, user), today = todayRiyadh_();
      var mine = readSheetRO_(SHEETS.HANDOFFS);
      var gotToday = 0, depToday = 0;
      mine.forEach(function (h) {
        if (h.toUserId === user.id && (h.status === 'confirmed' || h.status === 'completed') && h.confirmedAt && riyadhDayOf_(new Date(h.confirmedAt)) === today) gotToday += Number(h.amount || 0);
        if (h.kind === 'deposit' && h.fromUserId === user.id && h.status !== 'voided' && h.createdAt && riyadhDayOf_(new Date(h.createdAt)) === today) depToday += Number(h.amount || 0);
      });
      var toRec = (d.pendingForMe || []).filter(function (h) { return h.toUserId === user.id; });
      lines.push('*' + String(T.cashH).replace(/[:：]\s*$/, '') + '*', '');
      lines.push('• ' + T.heldNow + ': ' + waMoney_(d.heldAmount) + ' ' + T.sar);
      lines.push('• ' + T.toReceive + ': ' + toRec.length + (toRec.length ? ' — ' + waMoney_(toRec.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0)) + ' ' + T.sar : ''));
      lines.push('• ' + T.gotToday + ': ' + waMoney_(gotToday) + ' ' + T.sar);
      if (user.role === 'collector' || depToday) lines.push('• ' + T.depToday + ': ' + waMoney_(depToday) + ' ' + T.sar);
      if ((d.disputedInvolvingMe || []).length) lines.push('• ' + T.disputes + ': ' + d.disputedInvolvingMe.length);
      if (d.companyOutstanding != null) lines.push('• ' + T.notDep + ': ' + waMoney_(d.companyOutstanding) + ' ' + T.sar);
      var toRecAmt = toRec.reduce(function (s2, h) { return s2 + Number(h.amount || 0); }, 0);
      raw({ held: Number(d.heldAmount || 0), toRecN: toRec.length, toRecAmt: toRecAmt, got: gotToday, dep: depToday, depShow: user.role === 'collector' || depToday > 0.004, disp: (d.disputedInvolvingMe || []).length, out: d.companyOutstanding != null ? Number(d.companyOutstanding || 0) : null });
      card(T.cashH, today, waMoney_(d.heldAmount), T.sar, T.heldNow, [
        [T.toReceive + (toRec.length ? ' (' + toRec.length + ')' : ''), waToRec_(toRecAmt)],
        [T.gotToday, waMoney_(gotToday)],
        (user.role === 'collector' || depToday) ? [T.depToday, waMoney_(depToday)] : null,
        (d.disputedInvolvingMe || []).length ? [T.disputes, String(d.disputedInvolvingMe.length)] : null,
        d.companyOutstanding != null ? [T.notDep, waMoney_(d.companyOutstanding)] : null]);
      var cashCol = null; try { cashCol = waCollectLines_(user, T, lang, waPeriod_('', T), null); out.extra = waCollectBlocks_(cashCol, T); } catch (eX) { out.extra = null; }
      try {
        var CC = WA_CDASH_[lang] || WA_CDASH_.en, ndp = (d.disputedInvolvingMe || []).length;
        var cB = [{ k: 'hero', label: T.heldNow, value: waMoney_(d.heldAmount), unit: T.sar, note: '', dir: '',
          side: [[CC.toRec + (toRec.length ? ' (' + toRec.length + ')' : ''), waToRec_(toRecAmt)], [CC.got, waMoney_(gotToday)]], spark: cashCol ? waCollectSpark_(cashCol) : [], sparkLabel: CC.spark }];
        var cT = [[CC.toRec, waToRec_(toRecAmt), toRec.length + ' ' + CC.reqs, toRec.length ? 'warn' : 'ok'], [CC.got, waMoney_(gotToday), '', ''], [CC.depT, waMoney_(depToday), '', '']];
        cT.push([CC.disp, String(ndp), '', ndp ? 'down' : 'ok']);
        if (cashCol) cT.push([CC.tOpen, waMoney_(cashCol.open), cashCol.openN + ' ' + CC.reqs, '']);
        if (d.companyOutstanding != null) cT.push([CC.notDep, waMoney_(d.companyOutstanding), '', '']);
        cB.push({ k: 'tiles', items: cT });
        if (cashCol) waCollectCharts_(cashCol, T, lang).forEach(function (b) { cB.push(b); });
        if (cashCol) waAddAnalysis_(cB, cashCol.cv, lang);
        out.page = { page: 1, lang: lang, title: String(T.cashH).replace(/[:：]\s*$/, ''), sub: T.cardSub + ' · ' + waDayShort_(today), unit: T.sar,
          foot: fill_(T.fAsOf, { time: Utilities.formatDate(new Date(), 'Asia/Riyadh', 'HH:mm') }), b: cB, cvid: cashCol ? cashCol.cv : null };
      } catch (eCP) { out.page = null; }
      lines.push(fill_(T.more, { link: link }));
    } else if (intent === 'report') {
      var f = waFigures_(user, todayRiyadh_());
      raw({ f: f });
      lines.push('*' + fill_(T.reportH, { day: todayRiyadh_() }).replace(/:$/, '') + '*', '');
      if (f.company && f.yd && f.salesY > 0.004) {
        // the CEO's report: yesterday's full ledger, then today's open items, each block apart
        var chgY = waChange_(f.salesY, f.salesYPrev, T), GY = WA_LG_[lang] || WA_LG_.en;
        var blY = f.missingY != null ? f.yd.branches.length + ' ' + T.of + ' ' + (f.yd.branches.length + f.missingY) + ' ' + GY.entered : String(f.yd.branches.length);
        waLedgerLines_(f.yd, T, lang, '📊 ' + T.sSalesY + ' ' + yesterdayRiyadh_(), chgY, blY).forEach(function (x) { lines.push(x); });
        lines.push('', '📌 *' + GY.todayH + '*');
        if (f.sales != null) lines.push('▫️ ' + T.sSalesSoFar + ': *' + waMoney_(f.sales) + '*');
        if (f.outstanding != null) lines.push('▫️ ' + T.sOut + ': *' + waMoney_(f.outstanding) + '*');
        if (f.pendingN) lines.push('▫️ ' + T.sPending + ': *' + f.pendingN + '*' + (f.oldest ? ' (' + T.sOldest + ': ' + f.oldest + ')' : ''));
        if (f.held > 0.004) lines.push('▫️ ' + T.sHeld + ': *' + waMoney_(f.held) + '*');
      } else waSummaryParts_(f, T).forEach(function (x) { lines.push('▫️ ' + x); });
      if (waEmpty_(f)) lines.push(T.reportNone);
      if (f.company && f.yd && f.salesY > 0.004) card(T.btn.report + ' · ' + T.sSalesY, todayRiyadh_(), waSgn_(f.yd.net), T.sar, (WA_LG_[lang] || WA_LG_.en).cashLeft, [[(WA_LG_[lang] || WA_LG_.en).cashLeft, waSgn_(f.yd.net)]], null, waEqRows_(f.yd, WA_LG_[lang] || WA_LG_.en, T));
      else if (f.company) card(T.btn.report, todayRiyadh_(), f.yd && f.salesY > 0.004 ? waMoney_(f.yd.full) : waMoney_(f.salesY || 0), T.sar, f.yd && f.salesY > 0.004 ? (WA_LG_[lang] || WA_LG_.en).fullT + ' (' + T.sSalesY + ')' : T.sSalesY, f.yd && f.salesY > 0.004 ? [
        [(WA_LG_[lang] || WA_LG_.en).lessT, waMoney_(f.yd.lessT)], [(WA_LG_[lang] || WA_LG_.en).toCollect, waSgn_(f.yd.toCollect)],
        [(WA_LG_[lang] || WA_LG_.en).dep, waMoney_(f.yd.dep)], [(WA_LG_[lang] || WA_LG_.en).cashLeft, waSgn_(f.yd.net)]] : [
        f.sales != null ? [T.sSalesSoFar, waMoney_(f.sales)] : null,
        f.outstanding != null ? [T.sOut, waMoney_(f.outstanding)] : null,
        f.missingY != null ? [T.sMissing, String(f.missingY)] : null,
        f.pendingN ? [T.sPending, String(f.pendingN)] : null]);
      else card(T.btn.report, todayRiyadh_(), waMoney_(f.held), T.sar, T.sHeld, [
        f.toRecN ? [T.sToRec + ' (' + f.toRecN + ')', waToRec_(f.toRecAmt)] : null,
        [T.sGot, waMoney_(f.got)], f.dep > 0.004 || user.role === 'collector' ? [T.sDep, waMoney_(f.dep)] : null,
        f.sales != null ? [T.sSales, waMoney_(f.sales)] : null,
        f.pendingN ? [T.sPending, String(f.pendingN)] : null]);
      var rCol = null;
      try { rCol = waCollectLines_(user, T, lang, waPeriod_('', T), null); out.extra = (f.company && f.yd ? waSalesBlocks_(f.yd, T, lang) : []).concat(waCollectBlocks_(rCol, T)); } catch (eX) { out.extra = null; }
      if (out.extra) try { waMoreAnalysis_(out.extra, user, yesterdayRiyadh_(), f.company ? f.yd : null, rCol, null, T, lang); } catch (eMA) { /* the report as it was */ }
      lines.push(fill_(T.more, { link: link }));
    } else if (intent === 'collect') {
      var pc = waPeriod_(text, T), plc = waPlace_(user, text), cl = waCollectLines_(user, T, lang, pc, plc);
      if (!cl) return T.noSales;
      raw({ cl: cl, p: pc }, plc);
      cl.lines.forEach(function (x) { lines.push(x); });
      card(T.colH + (plc ? ' · ' + plc.name : ''), pc.to, waMoney_(cl.rem), T.sar, T.cRem, [
        [T.cSent, waMoney_(cl.total)], [T.cDep, waMoney_(cl.dep)], [T.cRem, waMoney_(cl.rem)], [T.cAllOpen, waMoney_(cl.open)]],
        cl.total > 0.004 ? cl.dep / cl.total : null);
      out.extra = waCollectBlocks_(cl, T);
      try { out.page = waCollectDash_(cl, T, lang, T.colH + (plc ? ' · ' + plc.name : ''), T.cardSub + ' · ' + waPeriodText_(pc)); } catch (eCD) { out.page = null; }
      lines.push(fill_(T.more, { link: link }));
    } else if (intent === 'full') {
      var fp = waFullPage_(user, T, lang);
      out.page = fp.spec; out.news = fp.news; raw(fp.d);
      fp.lines.forEach(function (x) { lines.push(x); });
      lines.push('', fill_(T.more, { link: link }));
    } else if (intent === 'monthly') {
      var mn = waMonthsAsked_(text), mpl = waPlace_(user, text), ml = waMonthlyLines_(user, T, lang, mn, mpl);
      if (!ml) return T.noSales;
      var msp = waMonthSpans_(mn); raw({ ml: ml, n: mn, from: msp[0].from, to: msp[msp.length - 1].to }, mpl);
      ml.lines.forEach(function (x) { lines.push(x); });
      card(T.mH + (mpl ? ' · ' + mpl.name : ''), yesterdayRiyadh_(), waMoney_(ml.gross), T.sar, T.gross + ' · ' + T.mTotal,
        ml.rows.slice(-4).reverse().map(function (r) { return [waMonthName_(r.s.ym, lang), waMoney_(r.gross)]; }));
      var mnm = WA_MONTHS_[lang] || WA_MONTHS_.en;
      out.extra = [{ k: 'cols', t: T.fMonths, n: T.fTotal + '  ' + waMoney_(ml.gross), p: ml.rows.some(function (r) { return r.s.partial; }) ? T.fPartial : '',
        items: ml.rows.map(function (r) { return [mnm[Number(r.s.ym.slice(5, 7)) - 1], Math.round(r.gross), r.s.partial ? 1 : 0, r.s.ym.slice(0, 4)]; }) }];
      try { waMonthlyBlocks_(ml, T, lang).forEach(function (b) { out.extra.push(b); }); } catch (eMB) { /* the trend alone */ }
      lines.push(fill_(T.more, { link: link }));
    } else if (intent === 'compare') {
      var pp = waPeriod_(text, T), plp = waPlace_(user, text), cm = waCompareLines_(user, T, lang, pp, plp);
      if (!cm) return T.noSales;
      raw({ cm: cm, p: pp }, plp);
      cm.lines.forEach(function (x) { lines.push(x); });
      var GC = WA_LG_[lang] || WA_LG_.en;
      card(T.cmpH + (plp ? ' · ' + plp.name : ''), pp.to, waPct_(cm.a.gross, cm.b.gross, T).replace(/^[^▲▼0-9—]+/, ''), '', T.gross + ' · ' + pp.label, [
        [T.gross + ' · ' + T.xNow, waMoney_(cm.a.gross)], [T.gross + ' · ' + T.xBefore, waMoney_(cm.b.gross)],
        [GC.cashLeft + ' · ' + T.xNow, waSgn_(cm.a.net)],
        [GC.qtyT + ' · ' + T.xNow, waQty_(cm.a.products.reduce(function (s, x) { return s + x.units; }, 0))]]);
      out.extra = [{ k: 'tiles', items: [[T.gross + ' · ' + T.xNow, waMoney_(cm.a.gross), '', ''], [T.gross + ' · ' + T.xBefore, waMoney_(cm.b.gross), '', ''],
        [GC.cashLeft + ' · ' + T.xNow, waSgn_(cm.a.net), '', ''], [GC.cashLeft + ' · ' + T.xBefore, waSgn_(cm.b.net), '', '']] }];
      try { waCompareBlocks_(cm, T, lang, pp).forEach(function (b) { out.extra.push(b); }); } catch (eCB) { /* the tiles alone */ }
      waSalesBlocks_(cm.a, T, lang).forEach(function (b) { out.extra.push(b); });
      try {
        var cg = cm.b.gross > 0.004 ? (cm.a.gross - cm.b.gross) / cm.b.gross * 100 : null, cq = cm.a.products.reduce(function (s, x) { return s + x.units; }, 0), RC = WA_RD_[waRdLang_(lang)];
        out.page = { page: 1, lang: lang, title: T.cmpH + (plp ? ' · ' + plp.name : ''), sub: waPeriodText_(pp) + ' ' + T.xVs + ' ' + waPeriodText_({ label: pp.pLabel, from: pp.pFrom, to: pp.pTo }), unit: T.sar,
          foot: fill_(T.fAsOf, { time: Utilities.formatDate(new Date(), 'Asia/Riyadh', 'HH:mm') }),
          b: [{ k: 'hero', label: T.gross + ' · ' + pp.label, value: waMoney_(cm.a.gross), unit: T.sar, note: cg == null ? '' : Math.abs(cg).toFixed(1) + '% ' + (pp.label === T.pYday ? T.vsPrev : '- ' + pp.pLabel), dir: cg == null ? '' : cg >= 0 ? 'up' : 'down',
            side: [[pp.pLabel, waMoney_(cm.b.gross)], [GC.cashLeft, waSgn_(cm.a.net)]] },
          { k: 'tiles', items: [[GC.toCollect, waSgn_(cm.a.toCollect), '', ''], [RC.pos, waMoney_(cm.a.dep), '', '']].concat(cq ? [[GC.qtyT, waQty_(cq), '', '']] : []) }].concat(out.extra.slice(1)) };
      } catch (eCP) { out.page = null; }
      try { out.vspec = waCompareVideo_(cm, T, lang, pp, plp); } catch (eV) { out.vspec = null; }
      lines.push(fill_(T.more, { link: link }));
    } else if (intent === 'today' || intent === 'yday' || intent === 'mtd' || intent === 'lastm') {
      var day = intent === 'today' ? todayRiyadh_() : yesterdayRiyadh_();
      var place = waPlace_(user, text);
      // "sales of Riyadh this week / this month": the range, against the one before (it used to be today only)
      var rng = intent === 'mtd' ? waPeriod_('month', T) : intent === 'lastm' ? waPeriod_('last month', T)
        : /#ytd|#lasty|week|month|أسبوع|اسبوع|شهر|ہفتہ|ہفتے|مہینہ|مہینے/i.test(String(text || '')) ? waPeriod_(text, T) : null;
      if (rng) day = rng.to;
      var sd = rng ? waSalesRange_(user, rng.from, rng.to, place) : waSalesDay_(user, day, place);
      if (!sd) return T.noSales;
      var scope = place ? '📍 ' + place.name : isCompanyWide_(user.role) ? T.scopeAll : user.role === 'cluster_manager' ? T.scopeArea : T.scopeBranch;
      var dayWord = rng ? waPeriodText_(rng) : intent === 'today' ? T.today : T.yday;
      raw({ sd: sd, prev: null, day: day, rng: rng, missing: null }, place);
      if (!sd.branches.length) lines.push(fill_(T.salesNone, { day: dayWord, scope: scope }));
      else {
        // laid out as a short management report (the owner, 2026-12-08): the total and its change,
        // how it was paid, the cash owed, how many branches reported, the leading branches
        var prev = null; try { prev = rng ? waSalesRange_(user, rng.pFrom, rng.pTo, place) : waSalesDay_(user, waPrevDay_(day), place); } catch (eP) { prev = null; }
        var chg = waChange_(sd.gross, prev && prev.gross, T, rng ? rng.pLabel : ''), G = WA_LG_[lang] || WA_LG_.en;
        var missing = null, missRows = null;
        if (isCompanyWide_(user.role) && !place && !rng) { try { missRows = missingEntryRows_(day); missing = missRows.length; } catch (eM) { missing = missRows = null; } }
        out.d.prev = prev; out.d.missing = missing;
        var bl = missing != null ? sd.branches.length + ' ' + T.of + ' ' + (sd.branches.length + missing) + ' ' + G.entered : String(sd.branches.length);
        waLedgerLines_(sd, T, lang, fill_(T.salesH, { day: rng ? dayWord : dayWord + ' ' + day, scope: scope }).replace(/^📊\s*/, '📊 ').replace(/:$/, ''), chg, bl)
          .forEach(function (x) { lines.push(x); });
        card(fill_(T.salesH, { day: dayWord, scope: scope }), day, waSgn_(sd.net), T.sar, G.cashLeft, [[G.cashLeft, waSgn_(sd.net)]], null, waEqRows_(sd, G, T));
        out.spec.eqT = waEqTitle_(T, day, rng);
        out.extra = waSalesBlocks_(sd, T, lang);
        try {
          out.page = waSalesDash_(user, T, lang, { sd: sd, prev: prev, place: place, day: day, rng: rng, missing: missing, missingRows: missRows, out: out, eq: waEqRows_(sd, G, T),
            vs: rng ? rng.pLabel : '', title: fill_(T.salesH, { day: dayWord, scope: scope }).replace(/^📊\s*/, '').replace(/:$/, ''), sub: T.cardSub + ' · ' + (rng ? waPeriodText_(rng) : waDayShort_(day)) });
        } catch (eD) { out.page = null; }
      }
      lines.push(fill_(T.more, { link: link }));
    } else {
      lines.push(waHi_(T, firstName_(user.name)));
      waMenuFor_(user).forEach(function (k, i) { lines.push((i + 1) + ' - ' + T.menu[k]); });
      lines.push('', T.placeHint);
      if (waAiOn_()) lines.push('', waAiT_(lang).hint);
      lines.push('', T.stopHint);
    }
  } catch (err) {
    // a refusal from a scoped action (forbidden, and the like) is not an error to show
    var msg = String(err && err.message || err);
    if (/^[a-z_]+$/.test(msg)) return T.noSales;
    throw err;
  }
  // every answer but the menu ends with the outlook and recommendations, just above the app link
  if (WA_VISION_INTENTS_.indexOf(intent) >= 0 && lines.length) {
    try {
      var vp = intent === 'report' || intent === 'full' || intent === 'cash' || intent === 'pending' ? null : waPlace_(user, text);
      var vis = waVision_(user, lang, vp, intent === 'report' ? f : null);
      if (vis && out.d) out.d.vis = { acts: vis.acts, trend: vis.data.weekTrend };
      if (vis) out.vision = { h: String(vis.lines[0] || '').replace(/[*]/g, ''), outlook: vis.data.outlook, recommendations: vis.data.recommendations };
      if (vis && vis.lines.length) {
        var tail = lines.pop();
        if (lines.length && lines[lines.length - 1] !== '') lines.push('');
        vis.lines.forEach(function (x) { lines.push(x); });
        lines.push('', tail);
      }
    } catch (eV) { if (eV && eV.replay) throw eV; }
  }
  if (intent !== 'full' && out.spec && !out.page) { try { out.page = waAnswerPage_(out.spec, out.extra, T); } catch (eP) { out.page = null; } }
  return waDir_(lines.join('\n'), lang);
}
// WhatsApp sets each line's direction from its first letter; a line that opens with spaces, an emoji, a figure
// or a * takes the phone's own direction, so an English report on an Arabic phone came out right-aligned with
// its colons on the wrong side (the owner, 2026-12-08). An invisible mark at the start of every line fixes it:
// left-to-right for English, right-to-left for Arabic and Urdu.
var WA_LRM_ = '‎';
function waDir_(text, lang) {
  var mk = lang === 'ar' || lang === 'ur' ? WA_RLM_ : WA_LRM_;
  return String(text == null ? '' : text).split('\n').map(function (l) {
    l = l.replace(/^[‎‏]+/, '');
    return l.trim() ? mk + l : l;
  }).join('\n');
}
var WA_VISION_INTENTS_ = ['pending', 'cash', 'report', 'collect', 'full', 'monthly', 'compare', 'today', 'yday'];

// ---------- Outlook and recommendations from the history (the owner, 2026-12-08) ----------
// "always a small vision and recommendations, based on historical data, in Arabic and English": every menu answer,
// the daily report and the assistant end with them. Arabic for an Arabic reader, English for everyone else (an Urdu
// reader too). Built from the last five weeks the person may see; never an error, at worst nothing.
var WA_V_ = {
  ar: { h: '🔭 *نظرة سريعة*', r: '💡 *توصيات*',
    wkUp: 'المبيعات في صعود: آخر 7 أيام {a} ريال مقابل {b} قبلها ({p})',
    wkDown: 'المبيعات في تراجع: آخر 7 أيام {a} ريال مقابل {b} قبلها ({p})',
    wkFlat: 'المبيعات مستقرة: آخر 7 أيام {a} ريال ({p})',
    today: 'المتوقع اليوم ({wd}): نحو {v} ريال حسب متوسط هذا اليوم',
    month: 'الشهر حتى أمس {mtd} ريال، والمتوقع لنهايته نحو {fc} ريال',
    noHist: 'لا يوجد سجل مبيعات كافٍ للتوقع بعد',
    rMissing: 'تابع {n} فرع لم تُدخل شيئاً أمس: {names}',
    rHeld: 'لديك {v} ريال نقداً: سلّمها أو أودعها اليوم',
    rPending: 'أنهِ المهام المعلّقة ({n})، أقدمها: {what}',
    rDrop: 'راجع فرع {b}: انخفضت مبيعاته {p} هذا الأسبوع عن الذي قبله',
    rRise: 'فرع {b} ارتفعت مبيعاته {p} هذا الأسبوع: اعرف السبب وكرّره في الفروع الأخرى',
    rOut: 'النقد غير المودع {v} ريال يعادل {d} أيام مبيعات: سرّع الإيداع',
    rZero: '{n} أيام بلا مبيعات في آخر أسبوع: تأكد أن كل الأيام أُدخلت',
    rHigh: 'غداً {wd} من أقوى الأيام ({p} عن المتوسط): جهّز المخزون والسيارات',
    rLow: 'غداً {wd} من أضعف الأيام ({p} عن المتوسط): وقت مناسب للصيانة والجرد',
    rOk: 'الأداء ضمن المعتاد: حافظ على الإدخال اليومي والإيداع في وقته' },
  en: { h: '🔭 *Outlook*', r: '💡 *Recommendations*',
    wkUp: 'Sales are rising: last 7 days {a} SAR against {b} the week before ({p})',
    wkDown: 'Sales are falling: last 7 days {a} SAR against {b} the week before ({p})',
    wkFlat: 'Sales are steady: last 7 days {a} SAR ({p})',
    today: 'Expected today ({wd}): about {v} SAR, the average for this weekday',
    month: 'Month to yesterday {mtd} SAR; month end forecast about {fc} SAR',
    noHist: 'Not enough sales history for a forecast yet',
    rMissing: 'Follow up {n} branch(es) that entered nothing yesterday: {names}',
    rHeld: 'You hold {v} SAR in cash: hand it over or bank it today',
    rPending: 'Clear your pending items ({n}), oldest first: {what}',
    rDrop: 'Check branch {b}: sales down {p} this week against last week',
    rRise: 'Branch {b} is up {p} this week: find out why and repeat it elsewhere',
    rOut: 'Cash not deposited, {v} SAR, is {d} days of sales: speed up deposits',
    rZero: '{n} day(s) with no sales in the last week: make sure every day was entered',
    rHigh: 'Tomorrow, {wd}, is one of the strongest days ({p} above average): prepare stock and cars',
    rLow: 'Tomorrow, {wd}, is one of the weakest days ({p} below average): a good day for maintenance and counts',
    rOk: 'Performance is within the usual range: keep entering every day and depositing on time' }
};
var WA_V_WD_ = {
  ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
};
function waVisionLang_(lang) { return lang === 'ar' ? 'ar' : 'en'; }
// {lines, short, data} or null. f: waFigures_'s result when the caller has it (cash, pending), else worked out here.
function waVision_(user, lang, place, f) {
  var L = waVisionLang_(lang), V = WA_V_[L], WD = WA_V_WD_[L], m = waMoney_;
  var y = yesterdayRiyadh_(), today = todayRiyadh_(), outl = [], recs = [];
  var data = { language: L, asOf: today, place: place ? place.name : 'all I may see', currency: 'SAR' };
  var guard = function (fn) { try { return fn(); } catch (e) { if (e && e.replay) throw e; return null; } };
  var pctAbs = function (x) { return Math.round(Math.abs(x) * 1000) / 10 + '%'; };
  var sumOf = function (a) { return a.reduce(function (s, x) { return s + x[1]; }, 0); };
  var wdOf = function (d) { return new Date(d + 'T12:00:00Z').getUTCDay(); };
  var trend = null, branchMove = null, zeroDays = 0, tomorrow = null, avgDay = 0;
  var sd = guard(function () { return waSalesRange_(user, waAddDays_(y, -34), y, place); });
  if (sd) {
    var bd = Object.create(null);
    (sd.rep.byDate || []).forEach(function (r) { var d = String(r.date).slice(0, 10); bd[d] = (bd[d] || 0) + Number(r.total || 0); });
    var days = [];
    for (var i = 34; i >= 0; i--) { var dd = waAddDays_(y, -i); days.push([dd, bd[dd] || 0]); }
    var active = days.filter(function (x) { return x[1] > 0.004; });
    if (active.length >= 7) {
      var last7 = days.slice(-7), a7 = sumOf(last7), b7 = sumOf(days.slice(-14, -7));
      var ch = b7 > 0.004 ? (a7 - b7) / b7 : null;
      trend = { last7Days: waAiR2_(a7), previous7Days: waAiR2_(b7), changePct: ch == null ? null : Math.round(ch * 1000) / 10 };
      var pS = ch == null ? '—' : (ch >= 0 ? '▲' : '▼') + pctAbs(ch);
      outl.push(fill_(ch != null && ch > 0.05 ? V.wkUp : ch != null && ch < -0.05 ? V.wkDown : V.wkFlat, { a: m(a7), b: m(b7), p: pS }));
      avgDay = sumOf(active) / active.length;
      var avgWd = function (w) { var xs = active.filter(function (x) { return wdOf(x[0]) === w; }); return xs.length ? sumOf(xs) / xs.length : null; };
      var te = avgWd(wdOf(today));
      if (te != null) { outl.push(fill_(V.today, { wd: WD[wdOf(today)], v: m(te) })); data.expectedToday = waAiR2_(te); }
      // the month: what is in up to yesterday, plus the last week's daily pace for every day left (today included)
      var ms = today.slice(0, 8) + '01', mtd = sumOf(days.filter(function (x) { return x[0] >= ms; }));
      var dim = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
      var fc = mtd + (a7 / 7) * (dim - Number(today.slice(8, 10)) + 1);
      outl.push(fill_(V.month, { mtd: m(mtd), fc: m(fc) }));
      data.monthToYesterday = waAiR2_(mtd); data.monthEndForecast = waAiR2_(fc);
      var tw = wdOf(waAddDays_(today, 1)), ta = avgWd(tw);
      if (ta != null && avgDay > 0.004) tomorrow = { weekday: WD[tw], dev: (ta - avgDay) / avgDay };
      zeroDays = last7.filter(function (x) { return x[1] <= 0.004; }).length;
      // the branch that moved most, week on week (two more reports, only when there is more than one branch)
      if (sd.branches.length > 1) guard(function () {
        var A = waSalesRange_(user, waAddDays_(y, -6), y, place), B = waSalesRange_(user, waAddDays_(y, -13), waAddDays_(y, -7), place);
        if (!A || !B) return;
        var now = Object.create(null), was = Object.create(null), names = Object.create(null);
        A.branches.forEach(function (b) { now[b.name] = b.v; names[b.name] = 1; });
        B.branches.forEach(function (b) { was[b.name] = b.v; names[b.name] = 1; });
        var drop = null, rise = null;
        Object.keys(names).forEach(function (n) {
          var a = now[n] || 0, b = was[n] || 0;
          if (b < 0.005) return;
          var c = (a - b) / b;
          if (c < -0.15 && (!drop || c < drop.c)) drop = { n: n, c: c };
          if (c > 0.15 && (!rise || c > rise.c)) rise = { n: n, c: c };
        });
        branchMove = { drop: drop, rise: rise };
      });
    } else outl.push(V.noHist);
  }
  if (trend) data.weekTrend = trend;
  // cash and what waits on the person
  var held = f ? Number(f.held || 0) : null, pendingN = f ? Number(f.pendingN || 0) : null, oldest = f ? f.oldest || '' : '', oldestK = f ? f.oldestKind || '' : '', outstanding = f ? f.outstanding : null;
  if (!f) {
    guard(function () { var d = actionDashboard_({}, user) || {}; held = Number(d.heldAmount || 0); outstanding = d.companyOutstanding != null ? Number(d.companyOutstanding || 0) : null; });
    guard(function () {
      var pa = actionMyPendingActions_({}, user) || {}, K = waT_(L).kinds, oldAt = null; pendingN = 0;
      (pa.items || []).forEach(function (it) {
        pendingN += Number(it.count || 0);
        var at = it.since ? new Date(it.since).getTime() : NaN;
        if (!oldest || (!isNaN(at) && (oldAt == null || at < oldAt))) { oldest = K[it.kind] || it.kind; oldestK = it.kind; if (!isNaN(at)) oldAt = at; }
      });
    });
  }
  // branches that entered nothing yesterday, for those who run branches
  var missing = null;
  if (!place && (isCompanyWide_(user.role) || user.role === 'cluster_manager' || user.role === 'store_manager')) {
    missing = guard(function () { var r = actionMissingEntryBranches_({ date: y }, user); return r && r.ok ? r.branches || [] : null; });
  }
  // the recommendations, most urgent first, three at most
  var acts = [];   // the same recommendations as raw figures, for waRender_
  if (missing && missing.length) acts.push({ k: 'rMissing', n: missing.length, names: missing.map(function (b) { return b.name || ''; }) });
  if (held > 0.004) acts.push({ k: 'rHeld', v: held });
  if (pendingN > 0) acts.push({ k: 'rPending', n: pendingN, kind: oldestK });
  if (branchMove && branchMove.drop) acts.push({ k: 'rDrop', b: branchMove.drop.n, p: branchMove.drop.c });
  if (!place && outstanding != null && avgDay > 0.004 && outstanding / avgDay >= 2) acts.push({ k: 'rOut', v: outstanding, d: Math.round(outstanding / avgDay * 10) / 10 });
  if (zeroDays > 0) acts.push({ k: 'rZero', n: zeroDays });
  if (branchMove && branchMove.rise) acts.push({ k: 'rRise', b: branchMove.rise.n, p: branchMove.rise.c });
  if (tomorrow && Math.abs(tomorrow.dev) > 0.15) acts.push({ k: tomorrow.dev > 0 ? 'rHigh' : 'rLow', wd: wdOf(waAddDays_(today, 1)), p: tomorrow.dev });
  if (missing && missing.length) recs.push(fill_(V.rMissing, { n: missing.length, names: missing.slice(0, 3).map(function (b) { return waTrName_(b.name || '', L); }).join(L === 'ar' ? '، ' : ', ') + (missing.length > 3 ? '…' : '') }));
  if (held > 0.004) recs.push(fill_(V.rHeld, { v: m(held) }));
  if (pendingN > 0) recs.push(fill_(V.rPending, { n: pendingN, what: oldest || '-' }));
  if (branchMove && branchMove.drop) recs.push(fill_(V.rDrop, { b: waTrName_(branchMove.drop.n, L), p: pctAbs(branchMove.drop.c) }));
  if (!place && outstanding != null && avgDay > 0.004 && outstanding / avgDay >= 2) recs.push(fill_(V.rOut, { v: m(outstanding), d: Math.round(outstanding / avgDay * 10) / 10 }));
  if (zeroDays > 0) recs.push(fill_(V.rZero, { n: zeroDays }));
  if (branchMove && branchMove.rise) recs.push(fill_(V.rRise, { b: waTrName_(branchMove.rise.n, L), p: pctAbs(branchMove.rise.c) }));
  if (tomorrow && tomorrow.dev > 0.15) recs.push(fill_(V.rHigh, { wd: tomorrow.weekday, p: '+' + pctAbs(tomorrow.dev) }));
  else if (tomorrow && tomorrow.dev < -0.15) recs.push(fill_(V.rLow, { wd: tomorrow.weekday, p: '-' + pctAbs(tomorrow.dev) }));
  recs = recs.slice(0, 3);
  if (!recs.length) recs.push(V.rOk);
  data.cashHeld = held == null ? undefined : waAiR2_(held);
  data.pendingItems = pendingN == null ? undefined : pendingN;
  if (outstanding != null) data.companyNotDeposited = waAiR2_(outstanding);
  if (missing) data.branchesWithNoEntryYesterday = missing.length;
  if (branchMove) data.branchWeekOnWeek = { biggestDrop: branchMove.drop ? [waTrName_(branchMove.drop.n, L), Math.round(branchMove.drop.c * 1000) / 10] : null, biggestRise: branchMove.rise ? [waTrName_(branchMove.rise.n, L), Math.round(branchMove.rise.c * 1000) / 10] : null };
  if (tomorrow) data.tomorrowVsAveragePct = { weekday: tomorrow.weekday, pct: Math.round(tomorrow.dev * 1000) / 10 };
  data.outlook = outl.slice(); data.recommendations = recs.slice();
  var lines = [];
  if (outl.length) { lines.push(V.h); outl.forEach(function (x) { lines.push('▫️ ' + x); }); lines.push(''); }
  lines.push(V.r); recs.forEach(function (x, k) { lines.push((k + 1) + '. ' + x); });
  return { lines: lines, short: recs[0], data: data, acts: acts };
}

// ---------- Admin ----------
// what the settings card shows; never a token or the app secret
function waAdminView_() {
  var c = waProps_();
  return {
    ok: true, configured: !!(c.token && c.phoneId), tokenSet: !!c.token, appSecretSet: !!c.appSecret,
    phoneId: c.phoneId, lang: c.lang, template: scriptProps_().WA_TEMPLATE || '', notice: c.notice || WA_NOTICE_DEFAULT_,
    roles: c.roles, bot: c.bot, verifyToken: waVerifyToken_(), chatReady: !!(c.token && c.phoneId && c.appSecret && c.bot),
    report: c.report, reportTpl: c.reportTpl, remind: c.remind, remindTpl: c.remindTpl, reportRoles: c.reportRoles, pairing: c.pairing,
    reportAt: '21:00', remindAt: '08:00', ai: c.ai, aiKeySet: !!c.aiKey, sttKeySet: !!c.sttKey, optedOut: waOptOutList_().length, lastReport: scriptProps_().WA_REPORT_DAY || '', lastRemind: scriptProps_().WA_REMIND_DAY || ''
  };
}
// Admin › Settings › WhatsApp: sends the notice template to the admin's own phone.
function actionAdminTestWhatsApp_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  if (!waCanSend_()) return { ok: false, error: 'not_configured' };
  if (!user.phone) return { ok: false, error: 'phone_required' };
  var c = waProps_();
  var r = waSendTemplate_(user.phone, c.notice || WA_NOTICE_DEFAULT_, c.lang, [firstName_(user.name), 'WhatsApp test / تجربة واتساب', DEFAULT_APP_URL]);
  logAudit_('admin_test_whatsapp', user.id, r.ok ? 'sent' : 'failed ' + (r.code || '') + ' ' + (r.error || ''));
  return { ok: true, sent: r.ok, code: r.code || null, reason: r.error || null };
}

// ---------- Daily report, morning reminder, opt-out, pairing (2026-12-07, the owner) ----------
// The owner: "automate send reports to every user and send reminders to every user". Two scheduled jobs:
//   waDailyReportsDaily_  21:00 Riyadh  each person's own day on template WA_REPORT_TEMPLATE (bgc_daily_report:
//                                       {{1}} first name, {{2}} date, {{3}} one-line summary, {{4}} link)
//   waRemindersDaily_     08:00 Riyadh  each person with something waiting on template WA_REMIND_TEMPLATE
//                                       (bgc_reminder: {{1}} first name, {{2}} how many, {{3}} the oldest, {{4}} link)
// Both are off until an admin turns them on (WA_REPORT / WA_REMIND = 'on'), go only to active users with a
// phone whose role is in WA_REPORT_ROLES (default every role) and who have not sent STOP, skip people with
// nothing to say, and run once a day (WA_REPORT_DAY / WA_REMIND_DAY) however often they are called.
// The figures come from the same scoped actions the chatbot uses, called with that person.

function waOptOutList_() {
  try { var a = JSON.parse(scriptProps_().WA_OPTOUT || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function waOptedOut_(userId) { return !!userId && waOptOutList_().indexOf(String(userId)) >= 0; }
// is this message a STOP or START that would change the person's choice? (an unpaired number has nothing to stop)
function waOptChange_(user, text, c) {
  if (c.pairing && !waIsPaired_(user)) return false;
  var i = waIntent_(text);
  return (i === 'stop' && !waOptedOut_(user.id)) || (i === 'start' && waOptedOut_(user.id));
}
function waSetOptOut_(userId, out) {
  var a = waOptOutList_().filter(function (x) { return x !== String(userId); });
  if (out) a.push(String(userId));
  setScriptProp_('WA_OPTOUT', JSON.stringify(a));
  logAudit_(out ? 'whatsapp_opt_out' : 'whatsapp_opt_in', userId, null);
}

// Pairing: WA_PAIRED = {userId: number}. A pairing counts only while the user's phone is still that number,
// so a number moved to someone else (or a phone changed in Users) needs a new code.
function waPairedMap_() {
  try { var o = JSON.parse(scriptProps_().WA_PAIRED || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { return {}; }
}
function waIsPaired_(user) {
  var m = waPairedMap_(), n = waNumber_(user.phone);
  return !!n && Object.prototype.hasOwnProperty.call(m, user.id) && m[user.id] === n;
}
// the code the app shows a signed-in person; good for 15 minutes, once
function actionWaPairCode_(req, user) {
  var c = waProps_();
  if (req && req.peek) return { ok: true, pairing: c.pairing && waCanSend_(c), paired: waIsPaired_(user), hasPhone: !!waNumber_(user.phone) };
  if (!c.pairing) return { ok: false, error: 'pairing_off' };
  if (!waNumber_(user.phone)) return { ok: false, error: 'phone_required' };
  var code = String(100000 + Math.floor(Math.random() * 900000));
  CacheService.getScriptCache().put('wapc_' + user.id, code, 900);
  logAudit_('whatsapp_pair_code', user.id, null);
  return { ok: true, code: code, minutes: 15 };
}
function waPairTry_(user, code, from) {
  var cache = CacheService.getScriptCache(), want = cache.get('wapc_' + user.id);
  if (!want || !waSafeEq_(want, code) || waNumber_(from) !== waNumber_(user.phone)) { logAudit_('whatsapp_pair_failed', user.id, null); return false; }
  cache.remove('wapc_' + user.id);
  var m = waPairedMap_(); m[user.id] = waNumber_(user.phone);
  setScriptProp_('WA_PAIRED', JSON.stringify(m));
  logAudit_('whatsapp_paired', user.id, waMask_(from));
  return true;
}

// One person's figures for a day, from their own scoped reads.
function waFigures_(user, day) {
  resetExecMemo_();
  setActiveArea_(user, null);
  var f = { held: 0, toRecN: 0, toRecAmt: 0, got: 0, dep: 0, sales: null, pendingN: 0, oldest: '' };
  var d = actionDashboard_({}, user) || {};
  f.held = Number(d.heldAmount || 0);
  (d.pendingForMe || []).forEach(function (h) { if (h.toUserId === user.id) { f.toRecN++; f.toRecAmt += Number(h.amount || 0); } });
  readSheetRO_(SHEETS.HANDOFFS).forEach(function (h) {
    if (h.toUserId === user.id && (h.status === 'confirmed' || h.status === 'completed') && h.confirmedAt && riyadhDayOf_(new Date(h.confirmedAt)) === day) f.got += Number(h.amount || 0);
    if (h.kind === 'deposit' && h.fromUserId === user.id && h.status !== 'voided' && h.createdAt && riyadhDayOf_(new Date(h.createdAt)) === day) f.dep += Number(h.amount || 0);
  });
  var salesOf = function (dd) {
    var rep = actionSalesReport_({ dateFrom: dd, dateTo: dd }, user);
    if (!rep || !rep.ok) return null;
    var tt = rep.totals || {};
    return Number(tt.storeCash || 0) + Number(tt.carCash || 0) + Number(tt.posCash || 0) + Number(tt.posSales || 0);
  };
  try { f.sales = salesOf(day); } catch (eS) { f.sales = null; }  // a role that may not read sales: left out, never an error
  // the company's figures for admin, finance, the CEO and the other company-wide roles: they hold no cash
  // themselves, and branches enter most of a day's sales the next morning, so their own figures were empty
  // (the owner, 2026-12-08)
  if (isCompanyWide_(user.role)) {
    f.company = true;
    try {
      var y = waSalesDay_(user, yesterdayRiyadh_());
      if (y) {
        f.salesY = y.gross; f.yd = y;
        var yp = waSalesDay_(user, waPrevDay_(yesterdayRiyadh_()));
        f.salesYPrev = yp ? yp.gross : null;
      }
    } catch (eY) { f.salesY = null; }
    f.outstanding = d.companyOutstanding != null ? Number(d.companyOutstanding || 0) : null;
    try { f.missingY = missingEntryRows_(yesterdayRiyadh_()).length; } catch (eM) { f.missingY = null; }
  }
  var T = waT_(userLang_(user)), oldestAt = null;
  var pa = actionMyPendingActions_({}, user) || {};
  ((pa && pa.items) || []).forEach(function (it) {
    f.pendingN += Number(it.count || 0);
    var at = it.since ? new Date(it.since).getTime() : NaN;
    if (!f.oldest || (!isNaN(at) && (oldestAt == null || at < oldestAt))) { f.oldest = T.kinds[it.kind] || it.kind; f.oldestKind = it.kind; if (!isNaN(at)) oldestAt = at; }
  });
  return f;
}
function waEmpty_(f) { return !f.company && f.held < 0.005 && !f.toRecN && f.got < 0.005 && f.dep < 0.005 && !(f.sales > 0.004) && !f.pendingN; }
function waSummaryParts_(f, T) {
  var out = [], m = function (n) { return waMoney_(n) + ' ' + T.sar; };
  if (f.company) {
    // the company first; a zero is said, so the report is never blank
    if (f.salesY != null) {
      var chg = waChange_(f.salesY, f.salesYPrev, T);
      out.push(T.sSalesY + ' ' + m(f.salesY) + (chg ? ' (' + chg + ')' : ''));
      if (f.yd && f.salesY > 0.004) {
        var G = WA_LG_[waLangOfT_(T)] || WA_LG_.en;
        if (f.yd.plusT > 0.004) out.push(G.plusT + ' ' + m(f.yd.plusT));
        out.push(G.lessT + ' ' + m(f.yd.lessT), G.toCollect + ' ' + m(f.yd.toCollect), G.dep + ' ' + m(f.yd.dep), G.cashLeft + ' ' + m(f.yd.net));
        if (f.yd.branches.length) out.push(T.topOne + ' ' + f.yd.branches[0].name + ' ' + m(f.yd.branches[0].v));
      }
    }
    if (f.sales != null) out.push(T.sSalesSoFar + ' ' + m(f.sales));
    if (f.outstanding != null) out.push(T.sOut + ' ' + m(f.outstanding));
    if (f.missingY != null) out.push(T.sMissing + ' ' + f.missingY);
    if (f.pendingN) out.push(T.sPending + ' ' + f.pendingN + (f.oldest ? ' (' + T.sOldest + ': ' + f.oldest + ')' : ''));
    if (f.held > 0.004) out.push(T.sHeld + ' ' + m(f.held));
    return out;
  }
  if (f.held > 0.004) out.push(T.sHeld + ' ' + m(f.held));
  if (f.toRecN) out.push(T.sToRec + ' ' + f.toRecN + ' (' + waToRec_(f.toRecAmt) + ')');
  if (f.got > 0.004) out.push(T.sGot + ' ' + m(f.got));
  if (f.dep > 0.004) out.push(T.sDep + ' ' + m(f.dep));
  if (f.sales > 0.004) out.push(T.sSales + ' ' + m(f.sales));
  if (f.pendingN) out.push(T.sPending + ' ' + f.pendingN + (f.oldest ? ' (' + T.sOldest + ': ' + f.oldest + ')' : ''));
  return out;
}
// who the scheduled messages go to
function waRecipients_(c) {
  var all = c.reportRoles.indexOf('*') >= 0, out = readSheet(SHEETS.USERS).filter(function (u) {
    return u && u.active !== false && waNumber_(u.phone) && (all || c.reportRoles.indexOf(u.role) >= 0) && !waOptedOut_(u.id) && (!c.pairing || waIsPaired_(u));
  });
  // a number on two accounts gets nothing scheduled: one person's figures must not reach the other
  var seen = Object.create(null); out.forEach(function (u) { var n = waNumber_(u.phone); seen[n] = (seen[n] || 0) + 1; });
  return out.filter(function (u) { return seen[waNumber_(u.phone)] === 1; });
}

// kind: 'report' | 'remind'. opt.force runs again on a day already done; opt.only = [userId] limits it.
// Never throws to the scheduler; returns {ok, sent, skipped, failed}.
function waRunDaily_(kind, opt) {
  opt = opt || {};
  var c = waProps_(), day = todayRiyadh_(), flag = kind === 'report' ? 'WA_REPORT_DAY' : 'WA_REMIND_DAY';
  var res = { ok: true, kind: kind, day: day, sent: 0, skipped: 0, failed: 0 };
  if (!waCanSend_(c) || !(kind === 'report' ? c.report : c.remind) && !opt.only) { res.off = true; return res; }
  if (!opt.force && scriptProps_()[flag] === day) { res.already = true; return res; }
  if (!opt.only) setScriptProp_(flag, day);   // claimed before sending: a second run the same day sends nothing
  var people = opt.only ? readSheet(SHEETS.USERS).filter(function (u) { return opt.only.indexOf(u.id) >= 0 && waNumber_(u.phone); }) : waRecipients_(c);
  people.forEach(function (u) {
    try {
      // the figures are worded in the template's language: an Arabic template never carries English lines
      var tl = /^(ar|en|ur)/.exec(String(c.lang || 'ar')), tLang = tl ? tl[1] : 'ar';
      var T = waT_(tLang), f = waFigures_(waAsLang_(u, tLang), day), r;
      if (kind === 'report') {
        if (waEmpty_(f) && !opt.only) { res.skipped++; return; }
        var line = waSummaryParts_(f, T).join(' · ') || T.reportNone;
        // and the first recommendation from the history (a template parameter holds no line break)
        try { var vis = waVision_(waAsLang_(u, tLang), tLang, null, f); if (vis && vis.short) line += ' · 💡 ' + vis.short; } catch (eV) { if (eV && eV.replay) throw eV; }
        r = waSendTemplate_(u.phone, c.reportTpl, c.lang, [firstName_(u.name), day, line, DEFAULT_APP_URL]);
      } else {
        // a collector is reminded while he holds cash or has cash to receive, even when no other item waits
        // on him (the owner, 2026-12-08: "ensure he sends reminders to the collectors")
        var n = f.pendingN, what = f.oldest || '-';
        if (!n && u.role === 'collector' && (f.held > 0.004 || f.toRecN)) {
          n = f.toRecN || 1;
          what = f.toRecN ? T.sToRec + ' ' + waToRec_(f.toRecAmt) + ' ' + T.sar : T.sHeld + ' ' + waMoney_(f.held) + ' ' + T.sar;
        }
        if (!n && !opt.only) { res.skipped++; return; }
        r = waSendTemplate_(u.phone, c.remindTpl, c.lang, [firstName_(u.name), String(n), what, DEFAULT_APP_URL]);
      }
      // then the full picture (the owner, 2026-12-09: "the reminder and the alarm for the collector with fully png"):
      // the collector his collections, anyone else what waits on him, the daily report the full page. Meta takes a
      // picture only inside the 24-hour window, so a refusal here is expected and only counted, never a failure.
      if (r.ok) {
        try {
          var pu = waAsLang_(u, tLang), po = {}, pk = kind === 'report' ? 'full' : u.role === 'collector' ? 'collect' : 'pending';
          var ptxt = waAnswer_(pu, pk, po, ''), pspec = po.page;
          if (pspec) { var pr = waSendPage_(u.phone, tLang, waCut_(String(ptxt).split('\n')[0].replace(/\*/g, ''), 200), pspec); if (pr && pr.ok) res.pages = (res.pages || 0) + 1; }
        } catch (eP) { if (eP && eP.replay) throw eP; }
      }
      if (r.ok) res.sent++; else { res.failed++; logAudit_('whatsapp_' + kind + '_failed', 'system', u.id + ' ' + (r.code || '') + ' ' + (r.error || '')); }
    } catch (e) { res.failed++; try { logAudit_('whatsapp_' + kind + '_failed', 'system', u.id + ' ' + String(e && e.message || e).slice(0, 200)); } catch (eA) {} }
  });
  logAudit_('whatsapp_' + kind + '_run', 'system', day + ' sent ' + res.sent + ', skipped ' + res.skipped + ', failed ' + res.failed);
  return res;
}
function waDailyReportsDaily_() { try { return waRunDaily_('report'); } catch (e) { console.error('whatsapp report: ' + e); } }
// ---------- Alerts the system raises by itself (2026-12-16, the owner: "self-raised alerts") ----------
// Once a day, after the reminders: a branch whose sales fell sharply against the same weekday of the four weeks
// before goes to its area manager; cash held past the held threshold, or a handover not received past the stale
// threshold, goes to that person. Everything also goes to the admins, operations managers and deputies. Sent
// through the reminder template (Meta's rule outside the 24-hour window), then the detail as free text, which
// arrives only inside the window. Rides the reminders switch; one run a day (WA_ALERT_DAY).
var WA_ALERT_T_ = {
  ar: { drop: '📉 {b}: مبيعات {day} {now} مقابل متوسط {base} (▼{pct}%)', held: '💰 {p} يحمل {amt} منذ {h} ساعة', wait: '⏳ {p} لم يستلم {amt} منذ {h} ساعة', head: '🚨 *تنبيهات النظام ليوم {day}*', sar: 'ريال', more: 'و{n} أخرى' },
  en: { drop: '📉 {b}: {day} sales {now} vs average {base} (▼{pct}%)', held: '💰 {p} has held {amt} for {h} h', wait: '⏳ {p} has not received {amt} for {h} h', head: '🚨 *System alerts for {day}*', sar: 'SAR', more: 'and {n} more' },
  ur: { drop: '📉 {b}: {day} کی فروخت {now}، اوسط {base} (▼{pct}%)', held: '💰 {p} کے پاس {amt} {h} گھنٹے سے', wait: '⏳ {p} نے {amt} {h} گھنٹے سے وصول نہیں کی', head: '🚨 *{day} کے سسٹم الرٹس*', sar: 'ریال', more: 'اور {n} مزید' }
};
var WA_ALERT_DROP_ = 0.5, WA_ALERT_MIN_BASE_ = 500;   // a fall to half or less, on a branch that usually sells 500+
function waAlertItems_(day) {
  var now = Date.now(), items = [], locs = Object.create(null), areas = Object.create(null), sales = Object.create(null);
  readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) { if (l && l.active !== false) locs[l.id] = l; });
  readSheetRO_(SHEETS.CLUSTERS).forEach(function (cl) { if (cl) areas[cl.id] = cl; });
  var days = [day]; for (var k = 1; k <= 4; k++) days.push(waAddDays_(day, -7 * k));
  var want = Object.create(null); days.forEach(function (d, i) { want[d] = i; });
  readSheetRO_(SHEETS.ENTRIES).forEach(function (e) {
    if (!e || e.voided || !locs[e.locationId] || want[e.date] == null) return;
    var row = sales[e.locationId] || (sales[e.locationId] = [0, 0, 0, 0, 0]);
    row[want[e.date]] += Number(entrySalesTotal_(e)) || 0;
  });
  Object.keys(sales).forEach(function (lid) {
    var r = sales[lid], base = (r[1] + r[2] + r[3] + r[4]) / 4;
    if (base < WA_ALERT_MIN_BASE_ || r[0] > base * WA_ALERT_DROP_) return;
    var l = locs[lid], cl = areas[l.clusterId];
    items.push({ k: 'drop', to: cl && cl.clusterManagerUserId ? [cl.clusterManagerUserId] : [], b: l.name || lid, now: Math.round(r[0]), base: Math.round(base),
      pct: Math.round((1 - r[0] / base) * 100), w: base - r[0] });
  });
  var heldMs = heldThresholdHours_() * 3600000, staleMs = staleThresholdHours_() * 3600000, P = Object.create(null);
  readSheetRO_(SHEETS.HANDOFFS).forEach(function (h) {
    if (!h || h.kind === 'deposit' || !h.toUserId) return;
    var k = null, since = null;
    if (h.status === 'confirmed' && !h.consumedBy) { k = 'held'; since = h.resolvedAt || h.confirmedAt || h.createdAt; }
    else if (h.status === 'pending') { k = 'wait'; since = h.collectorChangedAt && h.collectorChangedAt > (h.createdAt || '') ? h.collectorChangedAt : h.createdAt; }
    if (!k || !since) return;
    var age = now - new Date(since).getTime();
    if (!(age > (k === 'held' ? heldMs : staleMs))) return;
    var key = k + '|' + h.toUserId, x = P[key] || (P[key] = { k: k, to: [h.toUserId], who: h.toUserId, amt: 0, age: 0 });
    x.amt = Math.round((x.amt + Number(h.amount || 0)) * 100) / 100; if (age > x.age) x.age = age;
  });
  Object.keys(P).forEach(function (key) { var x = P[key]; if (x.amt > 0.004) { x.h = Math.floor(x.age / 3600000); x.w = x.amt; items.push(x); } });
  return items.sort(function (a, b) { return b.w - a.w; });
}
function waAlertLine_(it, T, names, day) {
  if (it.k === 'drop') return fill_(T.drop, { b: it.b, day: day, now: waMoney_(it.now), base: waMoney_(it.base), pct: it.pct });
  return fill_(T[it.k], { p: names[it.who] || '', amt: waMoney_(it.amt) + ' ' + T.sar, h: it.h });
}
function waAlertsRun_(opt) {
  opt = opt || {};
  var c = waProps_(), day = yesterdayRiyadh_(), res = { ok: true, kind: 'alert', day: day, sent: 0, skipped: 0, failed: 0, items: 0 };
  if (!waCanSend_(c) || !c.remind && !opt.only) { res.off = true; return res; }
  if (!opt.force && scriptProps_().WA_ALERT_DAY === day) { res.already = true; return res; }
  if (!opt.only) setScriptProp_('WA_ALERT_DAY', day);
  var items = waAlertItems_(day); res.items = items.length;
  if (!items.length && !opt.only) return res;
  var names = waAiNames_(), tl = /^(ar|en|ur)/.exec(String(c.lang || 'ar')), tLang = tl ? tl[1] : 'ar', T = WA_ALERT_T_[tLang];
  var people = opt.only ? readSheet(SHEETS.USERS).filter(function (u) { return opt.only.indexOf(u.id) >= 0 && waNumber_(u.phone); }) : waRecipients_(c);
  var watch = { admin: 1, operations_manager: 1, deputy_operations_manager: 1 };
  people.forEach(function (u) {
    var mine = items.filter(function (it) { return watch[u.role] || it.to.indexOf(u.id) >= 0; });
    if (!mine.length) { res.skipped++; return; }
    try {
      var lines = mine.map(function (it) { return waAlertLine_(it, T, names, day); });
      var shortL = lines.slice(0, 3).join(' · ') + (lines.length > 3 ? ' · ' + fill_(T.more, { n: lines.length - 3 }) : '');
      var r = waSendTemplate_(u.phone, c.remindTpl, c.lang, [firstName_(u.name), String(mine.length), waCut_(shortL, 900), DEFAULT_APP_URL]);
      if (r.ok) {
        res.sent++;
        if (lines.length > 3) try { waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: waNumber_(u.phone), type: 'text',
          text: { body: waCut_(waDir_(fill_(T.head, { day: day }) + '\n\n' + lines.slice(0, 25).join('\n'), tLang), 4000) } }); } catch (eT) { if (eT && eT.replay) throw eT; }
      } else { res.failed++; logAudit_('whatsapp_alert_failed', 'system', u.id + ' ' + (r.code || '') + ' ' + (r.error || '')); }
    } catch (e) { if (e && e.replay) throw e; res.failed++; }
  });
  logAudit_('whatsapp_alert_run', 'system', day + ' items ' + items.length + ', sent ' + res.sent + ', skipped ' + res.skipped + ', failed ' + res.failed);
  return res;
}
function waAlertsDaily_() { try { return waAlertsRun_(); } catch (e) { console.error('whatsapp alerts: ' + e); } }
// ---------- The morning newspaper (2026-12-23, the owner: "send the newspaper pdf automatically every morning for
// yesterday at 9 am") ----------
// 09:00 Riyadh. The server (server.mjs waPaper job) asks who gets it, has each paper written here, draws the PDF and
// sends it through waSendPaper_. Company-wide readers of one language share one paper; an area manager gets his own.
// Roles: script property WA_PAPER_ROLES (default every manager, the owner 2026-12-27: the company-wide roles and the
// area managers); off since 2026-12-28 (it took about 360 of the 1,000 free messages; the 8 am email and the Newspaper screen replace it), WA_PAPER=on brings it back; STOP in the chat stops it for a person.
// Meta's rule: outside 24 hours from a person's last message only an approved template arrives. So the template
// WA_PAPER_TEMPLATE (bgc_newspaper: a document header, {{1}} first name, {{2}} the day) is tried first; while Meta
// refuses it (not made yet, payment problem) the PDF goes as an ordinary document, which arrives inside the window only.
var WA_PAPER_TPL_ = 'bgc_newspaper';
var WA_PAPER_CAP_ = { ar: '☀️ صباح الخير {name}\n📰 صحيفة يوم {day}', en: '☀️ Good morning {name}\n📰 The newspaper for {day}', ur: '☀️ صبح بخیر {name}\n📰 {day} کا اخبار' };
// who gets today's paper; claimed before sending, so a second run the same day sends nothing
function waPaperStart_(e) {
  var p = scriptProps_(), c = waProps_(), today = todayRiyadh_(), res = { ok: true, day: yesterdayRiyadh_(), people: [] };
  if (p.WA_PAPER !== 'on' || !waCanSend_(c)) { res.off = true; return res; }
  if (!(e && e.force) && p.WA_PAPER_DAY === today) { res.already = true; return res; }
  setScriptProp_('WA_PAPER_DAY', today);
  var roles = String(p.WA_PAPER_ROLES || COMPANY_WIDE_ROLES.concat('cluster_manager').join(',')).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  res.people = waRecipients_(Object.assign({}, c, { reportRoles: roles }))
    .map(function (u) { return { id: u.id, key: (isCompanyWide_(u.role) ? 'all' : u.id) + '|' + userLang_(u) }; });
  return res;
}
// one person's paper: yesterday's sales report as its newspaper; no paper for a day without sales
function waPaperFor_(e) {
  var u = getById_(SHEETS.USERS, e && e.userId); if (!u || u.active === false) return { ok: false, error: 'not_found' };
  var lang = userLang_(u), card = {};
  waAnswer_(waAsLang_(u, lang), 'yday', card, '');
  if (!card.page) return { ok: true, none: true };
  return { ok: true, spec: card.news ? waPaperPage_(card.page, card.news, lang) : card.page, cars: card.news ? { userId: u.id, day: yesterdayRiyadh_() } : undefined, filename: 'BestGas-newspaper-' + yesterdayRiyadh_() + '.pdf' };
}
function waSendPaper_(e) {
  var u = getById_(SHEETS.USERS, e && e.userId), c = waProps_();
  if (!u || u.active === false || !waNumber_(u.phone) || waOptedOut_(u.id) || !/^https:\/\//.test(String(e.link || ''))) return { ok: false, error: 'invalid_input' };
  var name = firstName_(u.name), day = waDayShort_(yesterdayRiyadh_()), doc = { link: String(e.link), filename: String(e.filename || 'BestGas.pdf').slice(0, 120) };
  var r = waPost_({ messaging_product: 'whatsapp', to: waNumber_(u.phone), type: 'template', template: { name: scriptProps_().WA_PAPER_TEMPLATE || WA_PAPER_TPL_, language: { code: c.lang || 'ar' },
    components: [{ type: 'header', parameters: [{ type: 'document', document: doc }] }, { type: 'body', parameters: [{ type: 'text', text: name || '-' }, { type: 'text', text: day }] }] } });
  if (r && r.ok) return { ok: true, via: 'template' };
  var why = r && (r.error || r.code) || '';
  r = waSendDoc_({ to: waNumber_(u.phone), link: doc.link, filename: doc.filename, caption: fill_(WA_PAPER_CAP_[userLang_(u)] || WA_PAPER_CAP_.en, { name: name, day: day }) });
  return { ok: !!(r && r.ok), via: 'document', template: String(why).slice(0, 60), error: r && !r.ok ? String(r.error || r.code || '').slice(0, 60) : undefined };
}
// ---------- The Best Gas Newspaper screen (2026-12-28, the owner: "create a screen, its Best Gas Newspaper, cover all
// data in the whatsapp chatbot, especially all data in the sharp pdf") ----------
// Read-only. The answer is the chatbot's own page for the report asked (waAnswer_, the newspaper's extra pages included),
// so the screen, the picture and the PDF can never disagree. Who: the people who read the sales report or the dashboard;
// every figure is scoped by the actions waAnswer_ calls. req: {report, place: {city|areaId|locationId}, period, lang}.
var NP_PERIOD_ = { yday: 'yesterday', today: 'today', week: 'week', month: 'this month', lastm: 'last month', ytd: '#ytd', lasty: '#lasty' };
function npAllowed_(user) { return permAnyScreen_(user, ['scr_dashboard', 'scr_report', 'scr_comparison']); }
function npPlaceText_(p) {
  p = p || {};
  var kind = p.locationId ? ['loc', p.locationId] : p.areaId ? ['area', p.areaId] : p.city ? ['city', p.city] : null;
  return kind ? '#' + kind[0] + ':' + String(kind[1]).replace(/[|\r\n]/g, ' ').slice(0, 80) : '';
}
function npUser_(req, user) { return waAsLang_(user, ['ar', 'en', 'ur'].indexOf(req.lang) >= 0 ? req.lang : userLang_(user)); }
// where the cars' section goes: after the branches, as waPaperAddCars_ puts it in the PDF
function npCarsAt_(page, lang) {
  var P = WA_PAPER_[lang] || WA_PAPER_.en, at = -1;
  page.b.forEach(function (b, i) { if (at < 0 && b.k === 'section' && b.t !== P.sMoney && b.t !== P.sBranch) at = i; });
  return at < 0 ? page.b.length : at;
}
function actionGetNewspaper_(req, user) {
  if (!npAllowed_(user)) return { ok: false, error: 'forbidden' };
  var u = npUser_(req, user), lang = userLang_(u), T = waT_(lang), keys = waMenuFor_(user), menu = [];
  ['yday', 'today', 'week', 'mtd', 'lastm', 'full', 'report', 'monthly', 'collect', 'compare', 'cash', 'pending'].forEach(function (k) {
    if (k === 'week') menu.push({ k: k, t: T.pWeek, n: '' });
    else if (keys.indexOf(k) >= 0) menu.push({ k: k, t: T.btn[k] || k, n: T.menu[k] || '' });
  });
  var yNow = Number(todayRiyadh_().slice(0, 4)), YR = { ytd: 1, lasty: 1 };
  menu.push({ k: 'ytd', t: T.pYear + ' ' + yNow, n: '' }, { k: 'lasty', t: T.pLastY + ' ' + (yNow - 1), n: '' });
  var rep = String(req.report || 'yday');
  if (!menu.some(function (m) { return m.k === rep; })) return { ok: false, error: 'invalid_input' };
  var place = rep === 'full' || rep === 'cash' || rep === 'report' ? '' : npPlaceText_(req.place), pl = place ? waPlace_(u, place) : null;
  var period = rep === 'week' ? 'week' : YR[rep] ? '#' + rep : (rep === 'collect' || rep === 'compare') && hasOwn_(NP_PERIOD_, String(req.period || '')) && !(rep === 'compare' && YR[req.period]) ? NP_PERIOD_[req.period] : '';
  var card = {}, text = place + (period ? ' | ' + period : '');
  var said = waAnswer_(u, rep === 'week' || YR[rep] ? 'yday' : rep, card, text);
  var page = card.page && card.news ? waPaperPage_(card.page, card.news, lang) : card.page || null;
  var day = card.news && card.news.carDay || null;
  return { ok: true, report: rep, menu: menu, page: page, vision: card.vision || null, note: page ? '' : String(said || '').split('\n').map(function (x) { return x.replace(/[*\u200e\u200f]/g, '').trim(); }).filter(function (x) { return x && x.indexOf('http') < 0; })[0] || '',
    cars: page && day ? { day: day, at: npCarsAt_(page, lang), place: pl ? { city: pl.city, clusterId: pl.clusterId, locationId: pl.locationId } : null } : null,
    filename: 'BestGas-newspaper-' + rep + '-' + todayRiyadh_() + '.pdf' };
}
// the cars, asked apart because Odoo may take seconds: the section's blocks and its line for the front page
function actionGetNewspaperCars_(req, user) {
  if (!npAllowed_(user)) return { ok: false, error: 'forbidden' };
  var p = req.place || {}, r = waPaperAddCars_({ userId: user.id, day: req.day, place: { city: p.city || null, clusterId: p.clusterId || null, locationId: p.locationId || null },
    spec: { lang: userLang_(npUser_(req, user)), b: [{ k: 'lead', items: [] }] } });
  if (!r.ok) return { ok: false, error: r.error || 'invalid_input' };
  return { ok: true, blocks: r.spec.b.filter(function (b) { return b.k !== 'lead' && b.k !== 'section'; }), title: (r.spec.b.filter(function (b) { return b.k === 'section'; })[0] || {}).t || '', story: r.spec.b[0].items[0] || null };
}

// ---------- The same newspaper by email (2026-12-28, the owner: "daily mail at 8 am with the same news paper in
// whatsapp with the sharp pdf for the admin and ceo") ----------
// Meta refuses the WhatsApp paper until the account has a payment method, so it also goes by email, whatever the state
// of WhatsApp. The server (server.mjs paperMail job) asks who still has to get today's paper, draws the same PDF and
// sends it with the text made here. Readers: every active admin, and the accounts in the script property
// PAPER_MAIL_USERS (ids, comma separated; the default is the CEO's account). Being on this list is the owner's own
// word, so a reader whose other emails are stopped (noEmail) still gets this one. PAPER_MAIL=off stops it.
// PAPER_MAIL_SENT = {day, ids, tries}: a person is in ids only after the email left, so a failed one is tried again,
// three times a day at most (a send that timed out may have arrived after all).
var PAPER_MAIL_USERS_ = 'a7a20b38-3969-4f56-80e3-923c3425ef51';
var PAPER_MAIL_T_ = {
  ar: { dir: 'rtl', org: 'شركة الناقل الأفضل للغاز', app: 'تحصيل النقدية', sub: 'صحيفة بست غاز اليومية: {day}', hi: 'صباح الخير {name}،', tag: 'الصحيفة اليومية', att: 'الصحيفة كاملة في ملف PDF المرفق مع هذه الرسالة.', btn: 'افتح الصحيفة في النظام', top: 'أعلى الفروع مبيعاً', low: 'أقل الفروع مبيعاً', vs: '{a} مقابل {b}', why: 'تصلك هذه الصحيفة كل يوم الساعة 8 صباحًا، وفيها أرقام اليوم السابق.', foot: 'أرقام خاصة بالشركة. لا تعد توجيه هذه الرسالة خارجها.' },
  en: { dir: 'ltr', org: 'Best Gas Carrier Co.', app: 'Cash Collection', sub: 'Best Gas daily newspaper: {day}', hi: 'Good morning {name},', tag: 'Daily newspaper', att: 'The full newspaper is in the PDF attached to this email.', btn: 'Open the newspaper in the app', top: 'Top branches', low: 'Lowest branches', vs: '{a} against {b}', why: 'You get this newspaper every day at 8 am with the figures of the day before.', foot: 'Company figures. Please do not forward this email outside the company.' },
  ur: { dir: 'rtl', org: 'بیسٹ گیس کیریئر کمپنی', app: 'کیش کلیکشن', sub: 'بیسٹ گیس کا روزانہ اخبار: {day}', hi: 'صبح بخیر {name}،', tag: 'روزانہ اخبار', att: 'مکمل اخبار اس ای میل کے ساتھ منسلک PDF میں ہے۔', btn: 'سسٹم میں اخبار کھولیں', top: 'سب سے زیادہ فروخت والی برانچیں', low: 'سب سے کم فروخت والی برانچیں', vs: '{a} بمقابلہ {b}', why: 'یہ اخبار آپ کو ہر روز صبح 8 بجے پچھلے دن کے اعداد کے ساتھ ملتا ہے۔', foot: 'کمپنی کے اعداد و شمار۔ براہ کرم یہ ای میل کمپنی سے باہر نہ بھیجیں۔' }
};
function paperMailState_() {
  var o = null; try { o = JSON.parse(scriptProps_().PAPER_MAIL_SENT || 'null'); } catch (e) { o = null; }
  return o && o.day === todayRiyadh_() && Array.isArray(o.ids) ? { day: o.day, ids: o.ids, tries: o.tries || {} } : { day: todayRiyadh_(), ids: [], tries: {} };
}
// a company-wide reader only: an area manager's or a driver's id on the list would get a paper of other people's figures
function paperMailReaders_() {
  var p = scriptProps_(), ids = String(p.PAPER_MAIL_USERS == null ? PAPER_MAIL_USERS_ : p.PAPER_MAIL_USERS).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  return readSheet(SHEETS.USERS).filter(function (u) {
    return u && u.active !== false && String(u.email || '').indexOf('@') > 0 && (u.role === 'admin' || (ids.indexOf(u.id) >= 0 && isCompanyWide_(u.role)));
  });
}
// who still has to get today's paper
function paperMailStart_() {
  var res = { ok: true, day: yesterdayRiyadh_(), people: [] };
  if (scriptProps_().PAPER_MAIL === 'off') { res.off = true; return res; }
  var st = paperMailState_(), all = paperMailReaders_();
  res.people = all.filter(function (u) { return st.ids.indexOf(u.id) < 0 && !(Number(st.tries[u.id]) >= 3); }).map(function (u) { return { id: u.id, key: 'all|' + userLang_(u) }; });
  if (all.length && !res.people.length) res.already = true;
  return res;
}
// The email's front page (2026-12-28, the owner: "very bad design in the mail body itself"): the newspaper's own blocks
// drawn with tables, solid colours and px heights only, because Outlook draws with Word (no SVG, no flex, no div height).
// Nothing is worked out here except a bar's length and a percentage of two figures already on the page.
var PM_C_ = { cash: '#1D9E75', pos: '#F4A11B', credit: '#257DE0' };
function pmTab_(D, inner, st) { return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"' + D + ' style="width:100%;border-collapse:separate;' + (st || '') + '">' + inner + '</table>'; }
function pmN_(v) { return '<span dir="ltr" style="white-space:nowrap;">' + htmlEsc_(v) + '</span>'; }
function pmInt_(v) { return Math.round(Number(v || 0)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function pmBar_(pct, color, h) {   // a bar drawn from the reading side
  var p = Math.max(1, Math.min(100, Math.round(pct))), c = function (w, bg, cls) { return '<td' + (cls || '') + ' width="' + w + '%" height="' + h + '" bgcolor="' + bg + '" style="width:' + w + '%;height:' + h + 'px;background:' + bg + ';font-size:1px;line-height:' + h + 'px;mso-line-height-rule:exactly;">&nbsp;</td>'; };
  return '<tr>' + c(p, color) + (p < 100 ? c(100 - p, '#ECE7DA', ' class="m-chip"') : '') + '</tr>';
}
function paperMailBody_(b, x) {   // b: the paper's blocks. x: {T, rtl, hi, head, date}
  var T = x.T, rtl = x.rtl, M = MAIL_, h = htmlEsc_, F = mailFont_(rtl), D = ' dir="' + T.dir + '"', A = rtl ? 'right' : 'left', Z = rtl ? 'left' : 'right';
  var DK = '#1F3B2B', LN = '#E5E0D3', fs = function (px, c, more) { return 'font-family:' + F + ';font-size:' + px + 'px;color:' + c + ';' + (more || ''); };
  var first = function (k, list) { return (list || b).filter(function (y) { return y && y.k === k; })[0]; };
  var row = function (inner, top) { return '<tr><td class="m-px"' + D + ' style="padding:' + (top == null ? 26 : top) + 'px 32px 0;text-align:' + A + ';">' + inner + '</td></tr>'; };
  var title = function (t, n) { return '<div class="m-ink" style="' + fs(18, M.INK, 'font-weight:bold;line-height:1.5;') + '">' + h(t) + '</div>' + (n ? '<div class="m-muted" style="' + fs(13, M.MUTED, 'line-height:1.6;') + '">' + h(n) + '</div>' : ''); };
  var rule = '<tr><td class="m-px" style="padding:26px 32px 0;"><div class="m-line" style="border-top:1px solid ' + LN + ';font-size:1px;line-height:1px;">&nbsp;</div></td></tr>';
  var two = function (p, q) {   // side by side on a computer, one under the other on a phone
    if (!p || !q) return p || q || '';
    return pmTab_(D, '<tr><td class="m-col" width="48%" valign="top" style="width:48%;">' + p + '</td><td class="m-gap" width="4%" style="width:4%;font-size:1px;">&nbsp;</td><td class="m-col m-col2" width="48%" valign="top" style="width:48%;">' + q + '</td></tr>');
  };
  var chg = function (a, c) { a = Number(a || 0); c = Number(c || 0); if (!(c > 0.5)) return ''; var p = (a - c) / c * 100, up = p >= 0; return '<span class="' + (up ? 'm-up' : 'm-red') + '" style="color:' + (up ? '#0E6B43' : '#A3261C') + ';font-weight:bold;">' + pmN_((up ? '▲ ' : '▼ ') + Math.abs(p).toFixed(1) + '%') + '</span>'; };
  // the blocks between one section heading and the next
  var secOf = function (blk) { var i = b.indexOf(blk), s = i, e = i; while (s > 0 && b[s - 1].k !== 'section') s--; while (e < b.length - 1 && b[e + 1].k !== 'section') e++; return b.slice(s, e + 1); };
  var L = first('lead') || {}, H = first('hero'), out = [];

  // the masthead
  out.push('<tr><td class="m-px" bgcolor="' + M.G + '"' + D + ' style="background:' + M.G + ';padding:22px 32px 18px;">' + pmTab_(D,
    '<tr><td width="58" valign="middle" style="width:58px;"><img src="' + h(DEFAULT_APP_URL + 'assets/mail-logo.png') + '" width="58" height="58" alt="' + h(T.org) + '" style="display:block;border:0;width:58px;height:58px;"></td>' +
    '<td valign="middle" style="padding-' + A + ':16px;text-align:' + A + ';"><div class="m-name" style="' + fs(27, '#ffffff', 'font-weight:bold;line-height:1.35;') + '">' + h(L.name || T.tag) + '</div>' +
    '<div style="' + fs(14, '#DCE6D8', 'line-height:1.6;') + '">' + h(x.date) + '</div></td></tr>') + '</td></tr>' +
    '<tr><td height="4" bgcolor="' + M.GOLD + '" style="height:4px;background:' + M.GOLD + ';font-size:1px;line-height:4px;mso-line-height-rule:exactly;">&nbsp;</td></tr>');
  // the headline
  out.push(row('<div class="m-muted" style="' + fs(15, M.MUTED, 'line-height:1.6;') + '">' + h(x.hi) + '</div><div class="m-ink m-h1" style="' + fs(27, M.INK, 'font-weight:bold;line-height:1.4;margin-top:4px;') + '">' + h(x.head) + '</div>'));
  // the day's sales, large, with the 30 days
  if (H) {
    var sp = (H.spark || []).map(Number);
    var mx = Math.max.apply(null, sp.concat([1])), up = H.dir === 'up', dn = H.dir === 'down';
    out.push(row(pmTab_(D, '<tr><td class="m-box" bgcolor="' + DK + '" style="background:' + DK + ';border-radius:16px;padding:22px 24px 18px;text-align:' + A + ';">' +
      '<div style="' + fs(15, '#E7EFE5', 'line-height:1.5;') + '">' + h(H.label) + '</div>' +
      '<div class="m-amt" style="' + fs(42, '#ffffff', 'font-weight:bold;line-height:1.3;') + '">' + pmN_(H.value) + ' <span style="font-size:17px;">' + h(H.unit || '') + '</span></div>' +
      (H.note ? '<table role="presentation" cellpadding="0" cellspacing="0" border="0"' + D + ' style="margin-top:6px;"><tr><td bgcolor="' + (dn ? '#FBE1DD' : up ? '#D9F2E3' : '#E7EFE5') + '" style="background:' + (dn ? '#FBE1DD' : up ? '#D9F2E3' : '#E7EFE5') + ';border-radius:20px;padding:4px 13px;' + fs(14, dn ? '#8E1D14' : up ? '#0E5A39' : '#26382B', 'font-weight:bold;line-height:1.6;') + '">' + (dn ? '▼ ' : up ? '▲ ' : '') + h(H.note) + '</td></tr></table>' : '') +
      (H.side || []).map(function (s) { return '<div style="' + fs(16, '#ffffff', 'line-height:1.6;margin-top:10px;') + '">' + h(s[0]) + ': <b>' + pmN_(s[1]) + '</b></div>'; }).join('') +
      (sp.length > 2 ? pmTab_(D, '<tr>' + sp.map(function (v, i) { var z = Math.max(2, Math.round(v / mx * 64)), c = i === sp.length - 1 ? '#F2C66D' : '#A9CDB2'; return '<td valign="bottom" height="66" style="height:66px;padding:0 1px;vertical-align:bottom;">' + pmTab_('', '<tr><td height="' + z + '" bgcolor="' + c + '" style="height:' + z + 'px;background:' + c + ';font-size:1px;line-height:' + z + 'px;mso-line-height-rule:exactly;">&nbsp;</td></tr>') + '</td>'; }).join('') + '</tr>', 'table-layout:fixed;margin-top:16px;') +
        '<div style="' + fs(13, '#E7EFE5', 'line-height:1.6;margin-top:6px;') + '">' + h(H.sparkLabel || '') + '</div>' : '') + '</td></tr>'), 18));
  }
  // six figures, two to a row
  var ti = (first('tiles') || {}).items || [], tr = '';
  for (var i = 0; i < ti.length; i += 2) {
    tr += '<tr>' + [ti[i], ti[i + 1]].map(function (t, j) {
      var tone = t && t[3] === 'down' ? ['#A3261C', 'm-red'] : t && t[3] === 'warn' ? ['#8A5A00', 'm-warn'] : [M.MUTED, 'm-muted'];
      return (j ? '<td width="2%" style="width:2%;font-size:1px;">&nbsp;</td>' : '') + (t ? '<td class="m-paper" width="49%" valign="top" bgcolor="' + M.PAPER + '" style="width:49%;background:' + M.PAPER + ';border:1px solid ' + LN + ';border-radius:14px;padding:13px 16px;text-align:' + A + ';">' +
        '<div class="m-body" style="' + fs(14, M.BODY, 'line-height:1.5;') + '">' + h(t[0]) + '</div><div class="m-ink m-fig" style="' + fs(22, M.INK, 'font-weight:bold;line-height:1.45;') + '">' + pmN_(t[1]) + '</div>' +
        (t[2] ? '<div class="' + tone[1] + '" style="' + fs(13, tone[0], 'line-height:1.5;') + '">' + h(String(t[2]).replace(/\s{2,}/g, ' · ')) + '</div>' : '') + '</td>' : '<td width="49%" style="width:49%;">&nbsp;</td>');
    }).join('') + '</tr><tr><td height="12" colspan="3" style="height:12px;font-size:1px;line-height:12px;">&nbsp;</td></tr>';
  }
  if (tr) out.push(row(pmTab_(D, tr, 'table-layout:fixed;'), 14));
  // branches with no entry: the one thing to act on, so it comes before the detail
  var br = b.filter(function (y) { return y.k === 'bars' && !y.low; })[0], sec = br ? secOf(br) : [], miss = first('list', sec);
  if (miss && (miss.items || []).length) out.push(row(pmTab_(D, '<tr><td class="m-paper" bgcolor="#FCF3DE" style="background:#FCF3DE;border:1px solid #E6C98B;border-radius:14px;padding:14px 18px;text-align:' + A + ';"><div class="m-warn" style="' + fs(15, '#7A5000', 'font-weight:bold;line-height:1.6;') + '">' + h(miss.t) + ' (' + pmN_(miss.items.length) + ')</div><div class="m-body" style="' + fs(15, M.BODY, 'line-height:1.8;') + '">' + miss.items.map(function (y) { return h(y[0]); }).join(rtl ? '، ' : ', ') + '</div></td></tr>'), 10));
  // how the sales were paid
  var st = b.filter(function (y) { return y.k === 'stack' && y.pay; })[0], ps = st ? st.parts.filter(function (p) { return Number(p[2]) > 0; }) : [], tot = ps.reduce(function (s, p) { return s + Number(p[2]); }, 0);
  if (tot > 0) out.push(rule, row(title(st.t) + pmTab_(D, '<tr>' + ps.map(function (p) { var w = Math.max(1, Math.round(p[2] / tot * 100)); return '<td width="' + w + '%" height="26" bgcolor="' + PM_C_[p[0]] + '" style="width:' + w + '%;height:26px;background:' + PM_C_[p[0]] + ';font-size:1px;line-height:26px;mso-line-height-rule:exactly;">&nbsp;</td>'; }).join('') + '</tr>', 'margin:10px 0 6px;') +
    pmTab_(D, ps.map(function (p) { return '<tr><td width="22" style="width:22px;padding:7px 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="13" height="13" bgcolor="' + PM_C_[p[0]] + '" style="width:13px;height:13px;background:' + PM_C_[p[0]] + ';font-size:1px;line-height:13px;">&nbsp;</td></tr></table></td><td class="m-body" style="' + fs(15, M.BODY, 'line-height:1.6;text-align:' + A + ';padding:5px 0;') + '">' + h(p[1]) + '</td><td class="m-ink" style="' + fs(16, M.INK, 'font-weight:bold;text-align:' + Z + ';padding:5px 8px;') + '">' + pmN_(pmInt_(p[2])) + '</td><td class="m-muted" width="62" style="' + fs(15, M.MUTED, 'width:62px;text-align:' + Z + ';padding:5px 0;') + '">' + pmN_((p[2] / tot * 100).toFixed(1) + '%') + '</td></tr>'; }).join('')), 22));
  // the day's cash equation
  var eq = first('eq');
  if (eq) out.push(rule, row(title(eq.t) + pmTab_(D, eq.rows.map(function (r, i, all) {
    var last = i === all.length - 1, sum = r[0] === '=', bg = last ? DK : sum ? M.PAPER : '', c = last ? '#ffffff' : M.INK, pd = (last ? '13px ' : '9px ') + '12px', ln = bg ? '' : 'border-bottom:1px solid ' + LN + ';';
    var td = function (inner, more, ra) { return '<td class="' + (last ? '' : 'm-ink') + (sum && !last ? ' m-paper' : '') + (bg ? '' : ' m-line') + '"' + (bg ? ' bgcolor="' + bg + '"' : '') + ' style="' + (bg ? 'background:' + bg + ';' : '') + ln + 'padding:' + pd + ';' + fs(last ? 17 : 15, c, 'line-height:1.5;' + (last || sum ? 'font-weight:bold;' : '') + more) + '">' + inner + '</td>'; };
    return '<tr>' + td((r[0] ? '<span dir="ltr">' + (r[0] === '-' ? '−' : h(r[0])) + '</span>&nbsp; ' : '') + h(r[1]), 'text-align:' + A + ';') + td(pmN_(r[2]), 'text-align:' + Z + ';') + '</tr>'; }).join(''), 'margin-top:8px;'), 22));
  // the branches: first and last, then who moved most
  var bars = function (y, color, name) { var it = (y.items || []).slice(0, 5), top = Math.max.apply(null, it.map(function (z) { return Number(z[1]) || 0; }).concat([1]));
    return title(name) + it.map(function (z, i) { return pmTab_(D, '<tr><td class="m-ink" style="' + fs(15, M.INK, 'line-height:1.5;text-align:' + A + ';padding:9px 0 4px;') + '">' + (i + 1) + '. ' + h(z[0]) + '</td><td class="m-ink" style="' + fs(15, M.INK, 'font-weight:bold;text-align:' + Z + ';padding:9px 0 4px;') + '">' + pmN_(pmInt_(z[1])) + '</td></tr>') + pmTab_(D, pmBar_(Number(z[1]) / top * 100, color, 9), 'table-layout:fixed;'); }).join(''); };
  var low = sec.filter(function (y) { return y.k === 'bars' && y.low; })[0], mv = sec.filter(function (y) { return y.k === 'pairs'; });
  if (br) out.push(rule, row(two(bars(br, '#0F6E56', T.top), low && bars(low, '#D98E2B', T.low)), 22));
  var pairs = function (y) { return title(y.t, y.now && y.before ? T.vs.replace('{a}', y.now).replace('{b}', y.before) : '') + pmTab_(D, (y.items || []).slice(0, 5).map(function (z) { return '<tr><td class="m-ink m-line" style="border-bottom:1px solid ' + LN + ';' + fs(15, M.INK, 'line-height:1.5;text-align:' + A + ';padding:8px 0;') + '">' + h(z[0]) + '<div class="m-muted" style="' + fs(13, M.MUTED, '') + '">' + pmN_(pmInt_(z[2])) + (rtl ? ' ← ' : ' → ') + pmN_(pmInt_(z[1])) + '</div></td><td class="m-line" style="border-bottom:1px solid ' + LN + ';' + fs(15, M.INK, 'text-align:' + Z + ';padding:8px 0;') + '">' + chg(z[1], z[2]) + '</td></tr>'; }).join(''), 'margin-top:4px;'); };
  if (mv.length) out.push(rule, row(two(pairs(mv[0]), mv[1] && pairs(mv[1])), 22));
  // the stories the charts above do not already tell
  var more = (L.items || []).filter(function (s) { return Array.isArray(s) && s[2] && ['card', 'sales', 'store', 'bell'].indexOf(s[0]) < 0; });
  if (more.length) out.push(rule, row(more.map(function (s) { return '<div class="m-body" style="' + fs(15, M.BODY, 'line-height:1.8;padding:0 0 12px;') + '"><b class="m-ink" style="font-size:16px;color:' + M.INK + ';">' + h(s[1]) + '</b><br>' + h(s[2]) + '</div>'; }).join(''), 22));
  // the attached paper, and the way in
  out.push(row(pmTab_(D, '<tr><td class="m-paper" bgcolor="' + M.PAPER + '" style="background:' + M.PAPER + ';border:1px solid ' + LN + ';border-radius:14px;padding:16px 18px;">' + pmTab_(D, '<tr><td width="52" valign="middle" style="width:52px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="50" height="50" align="center" valign="middle" bgcolor="#A3322A" style="width:50px;height:50px;background:#A3322A;border-radius:10px;font-family:Arial,sans-serif;font-size:15px;font-weight:bold;color:#ffffff;text-align:center;">PDF</td></tr></table></td><td class="m-ink" valign="middle" style="padding-' + A + ':14px;' + fs(16, M.INK, 'font-weight:bold;line-height:1.6;text-align:' + A + ';') + '">' + h(T.att) + '</td></tr>') + '</td></tr>'), 18));
  out.push('<tr><td class="m-px" style="padding:20px 32px 0;">' + mailButton_(T.btn, DEFAULT_APP_URL + '?open=screen:newspaper', rtl) + '</td></tr>');
  return out.join('');
}
// one person's email; the server adds the PDF. e: {userId, b} (b: the blocks of the paper the PDF was drawn from)
function paperMailMsg_(e) {
  var u = paperMailReaders_().filter(function (x) { return x.id === (e && e.userId); })[0]; if (!u) return { ok: false, error: 'not_found' };
  var lang = userLang_(u), T = PAPER_MAIL_T_[lang] || PAPER_MAIL_T_.en, rtl = T.dir === 'rtl', b = (e && Array.isArray(e.b) ? e.b : []).filter(function (x) { return x && x.k; });
  var L = b.filter(function (x) { return x.k === 'lead'; })[0] || {}, day = waDayShort_(yesterdayRiyadh_()), sub = fill_(T.sub, { day: day }), hi = fill_(T.hi, { name: firstName_(u.name) }), head = String(L.h || sub);
  var pts = (Array.isArray(L.items) ? L.items : []).filter(function (s) { return Array.isArray(s) && s[2]; });   // [icon, title, sentence]
  var open = mailOpen_(lang, T.dir, sub, head, 660).replace('</style>', '@media (max-width:520px){.m-col{display:block!important;width:100%!important}.m-gap{display:none!important}.m-col2{padding-top:26px!important}.m-name{font-size:22px!important}.m-fig{font-size:18px!important}.m-box{padding:18px 16px 14px!important}}' +
    '@media (prefers-color-scheme:dark){.m-up{color:#7FD1A3!important}.m-warn{color:#E7B255!important}}</style>');
  var html = open + paperMailBody_(b, { T: T, rtl: rtl, hi: hi, head: head, date: String(L.date || day) }) + mailClose_({ rtl: rtl, why: T.why, foot: T.foot, width: 660 });
  return { ok: true, msg: { to: u.email, subject: sub, body: [hi, '', head, ''].concat(pts.map(function (s) { return s[1] + ': ' + s[2]; }), ['', T.att, '', DEFAULT_APP_URL, '', T.why]).join('\n'), html: html, name: config_().senderName || 'Best Gas Collections' } };
}
// after the send: noted once it left, or the reason kept in the mail check
function paperMailDone_(e) {
  var st = paperMailState_(), id = String(e && e.userId || '');
  if (e && e.ok) { if (st.ids.indexOf(id) < 0) st.ids.push(id); } else st.tries[id] = Number(st.tries[id] || 0) + 1;
  setScriptProp_('PAPER_MAIL_SENT', JSON.stringify(st));
  if (e && e.ok) {
    mailNote_(true); logAudit_('paper_mail', 'system', 'newspaper of ' + yesterdayRiyadh_() + ' emailed: ' + e.userId);
  } else mailNote_(false, (e && e.error) || 'paper mail');
  return { ok: true };
}
function waRemindersDaily_() { try { return waRunDaily_('remind'); } catch (e) { console.error('whatsapp reminder: ' + e); } }

// Admin › Settings › WhatsApp: "send me my report / reminder now" (to the admin only, even if empty)
function actionAdminTestWhatsAppDaily_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  if (!waCanSend_()) return { ok: false, error: 'not_configured' };
  if (!waNumber_(user.phone)) return { ok: false, error: 'phone_required' };
  var kind = req.kind === 'remind' ? 'remind' : req.kind === 'alert' ? 'alert' : 'report';
  var r = kind === 'alert' ? waAlertsRun_({ only: [user.id], force: true }) : waRunDaily_(kind, { only: [user.id], force: true });
  logAudit_('admin_test_whatsapp_' + kind, user.id, r.sent ? 'sent' : 'failed');
  return { ok: true, sent: r.sent > 0, kind: kind };
}

// ---------- The assistant: free questions answered from the asker's own data (the owner, 2026-12-08) ----------
// A question the menu does not cover goes to Claude in two steps, because a model call takes many seconds and
// the webhook runs under the app's write lock: the webhook only answers "one moment" and leaves a job in its
// result (WA_AI_JOBS_); the server then runs waAiAnswer_ in read mode, which asks Claude, lets it call the
// tools below as that person (every tool is an action the app already scopes to its caller), sends the answer
// and writes nothing. waAiAudit_ then writes the one audit row. The key is typed by the admin in
// Admin > Settings > WhatsApp (WA_AI_KEY) and never leaves the server.
var WA_AI_URL_ = 'https://api.anthropic.com/v1/messages';
var WA_AI_MODEL_ = 'claude-opus-5-5';
var WA_AI_ROUNDS_ = 7;          // model calls per question; the server gives this run 40 replays (server.mjs)
// web search and fetch (Anthropic server tools); a request refused for them is sent again without
var WA_AI_WEB_ = [
  { type: 'web_search_20260209', name: 'web_search', max_uses: 5, user_location: { type: 'approximate', country: 'SA', city: 'Riyadh', timezone: 'Asia/Riyadh' } },
  { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 3 }
];
var WA_AI_MEMORY_SEC_ = 3600;   // the conversation is remembered for an hour
var WA_AI_MEMORY_N_ = 10;       // the last five questions and answers
var WA_AI_JOBS_ = null;
// The animated report (the owner, 2026-12-15, motion graphics): after a report's picture and buttons have gone, the
// server draws a five-second video of its main figure and chart (server/wa-video.mjs) and sends it with
// waSendVideo_. Queued here, made there, so nobody waits for it. Once per report per person in ten minutes.
var WA_VID_JOBS_ = null, WA_SLIP_JOBS_ = null, WA_PAGE_JOBS_ = null;
var WA_VIDEO_INTENTS_ = ['today', 'yday', 'mtd', 'lastm', 'monthly', 'collect', 'cash', 'pending', 'compare'];
// the comparison video (the owner, 2026-12-15: 'the same full video for comparison, with more details'): every key figure
// now against before, products, cities, the branches that rose and fell most, and the period's days
var WA_CMPV_ = {
  ar: { sales: 'المبيعات', card: 'مبيعات الشبكة (تودع في البنك)', credit: 'المبيعات الآجلة', net: 'صافي النقد', dep: 'المودع في البنك', units: 'الوحدات المباعة', br: 'الفروع البائعة', diff: 'الفرق', vs: 'مقابل',
    key: 'الأرقام الرئيسية مقارنة', prod: 'الكميات حسب الصنف', city: 'المبيعات حسب المدينة', up: 'أكبر الفروع ارتفاعاً', down: 'أكبر الفروع انخفاضاً', days: 'المبيعات يوماً بيوم' },
  en: { sales: 'Sales', card: 'POS sales (to the bank)', credit: 'Credit sales', net: 'Net cash', dep: 'Banked', units: 'Units sold', br: 'Branches selling', diff: 'Difference', vs: 'vs',
    key: 'Key figures compared', prod: 'Quantities by item', city: 'Sales by city', up: 'Branches that rose most', down: 'Branches that fell most', days: 'Sales day by day' },
  ur: { sales: 'فروخت', card: 'کارڈ فروخت (بینک میں)', credit: 'ادھار فروخت', net: 'خالص نقد', dep: 'بینک میں جمع', units: 'فروخت شدہ یونٹ', br: 'فروخت والی برانچز', diff: 'فرق', vs: 'بمقابلہ',
    key: 'اہم اعداد کا موازنہ', prod: 'اشیاء کے لحاظ سے مقدار', city: 'شہر کے لحاظ سے فروخت', up: 'سب سے زیادہ بڑھنے والی برانچز', down: 'سب سے زیادہ گرنے والی برانچز', days: 'روزانہ فروخت' }
};
function waCompareVideo_(cm, T, lang, p, place) {
  var V = WA_CMPV_[lang] || WA_CMPV_.en, a = cm.a, b = cm.b || {}, R = function (n) { return Math.round(Number(n || 0)); };
  var cap = function (x) { x = String(x || ''); return x.charAt(0).toUpperCase() + x.slice(1); }, NOW = cap(T.xNow), BEF = cap(T.xBefore);
  if (!a || !(a.gross > 0.004 || b.gross > 0.004)) return null;
  var units = function (x) { return (x.products || []).reduce(function (t, y) { return t + Number(y.units || 0); }, 0); };
  var sellers = function (x) { return (x.branches || []).filter(function (y) { return y.v > 0.004; }).length; };
  var pct = b.gross > 0.004 ? (a.gross - b.gross) / b.gross * 100 : null;
  var pb = Object.create(null); (b.products || []).forEach(function (x) { pb[x.name] = x.units; });
  var cityOf = function (x) { var c = Object.create(null); (x.branches || []).forEach(function (y) { var k = waTrName_(y.city || '', lang) || '—'; c[k] = (c[k] || 0) + y.v; }); return c; };
  var ca = cityOf(a), cb = cityOf(b), cities = Object.keys(ca).concat(Object.keys(cb).filter(function (k) { return !(k in ca); }));
  var bb = Object.create(null); (b.branches || []).forEach(function (y) { bb[y.name] = y.v; });
  var moves = (a.branches || []).map(function (y) { return [waTrName_(y.name, lang), R(y.v), R(bb[y.name] || 0), y.v - (bb[y.name] || 0), waTrName_(y.city || '', lang)]; });
  var bd = ((a.rep && a.rep.byDate) || []).slice().sort(function (x, y) { return String(x.date) < String(y.date) ? -1 : 1; });
  return { lang: lang, title: T.cmpH + (place ? ' · ' + place.name : ''), sub: waPeriodText_(p) + '  ' + V.vs + '  ' + waPeriodText_({ label: p.pLabel, from: p.pFrom, to: p.pTo }),
    hero: { label: V.sales, value: waMoney_(a.gross), unit: T.sar, note: pct == null ? '' : Math.abs(pct).toFixed(1) + '% ' + V.vs + ' ' + T.xBefore, dir: pct == null ? '' : pct >= 0 ? 'up' : 'down',
      side: [[BEF, waMoney_(b.gross || 0)], [V.diff, waMoney_((a.gross || 0) - (b.gross || 0))]] },
    pairs: { t: V.key, now: NOW, before: BEF, items: [[V.sales, R(a.gross), R(b.gross)], [V.card, R(a.dep), R(b.dep)], [V.credit, R(a.credit), R(b.credit)],
      [V.net, R(a.net), R(b.net)], [V.units, R(units(a)), R(units(b))], [V.br, sellers(a), sellers(b)]] },
    pprod: (a.products || []).length ? { t: V.prod, now: NOW, before: BEF, items: a.products.slice(0, 8).map(function (x) { return [x.name, R(x.units), R(pb[x.name] || 0)]; }) } : null,
    pcity: cities.length > 1 ? { t: V.city, now: NOW, before: BEF, items: cities.map(function (k) { return [k, R(ca[k]), R(cb[k])]; }).sort(function (x, y) { return y[1] - x[1]; }).slice(0, 8) } : null,
    up: moves.filter(function (x) { return x[3] > 0.5; }).sort(function (x, y) { return y[3] - x[3]; }).slice(0, 5).map(function (x) { return [x[0], x[1], x[2], x[4]]; }),
    down: moves.filter(function (x) { return x[3] < -0.5; }).sort(function (x, y) { return x[3] - y[3]; }).slice(0, 5).map(function (x) { return [x[0], x[1], x[2], x[4]]; }),
    upT: V.up, downT: V.down,
    cols: bd.length > 1 ? { t: V.days, items: bd.slice(-31).map(function (r) { var d = String(r.date).slice(0, 10); return [d.slice(8, 10) + '.' + d.slice(5, 7), R(r.total)]; }) } : null };
}
function waVideoSpec_(page) {
  if (page && page.vspec) return page.vspec;
  if (!page || !page.b) return null;
  var find = function (k) { for (var i = 0; i < page.b.length; i++) if (page.b[i] && page.b[i].k === k) return page.b[i]; return null; };
  var h = find('hero'); if (!h) return null;
  var c = find('cols'), b = find('bars'), tl = find('tiles'), v = page.vid || null, w = v || page.cvid || null;
  var cs = page.b.filter(function (x) { return x && x.k === 'cols'; });
  // nothing to show: a zero and no chart is not worth a video
  if (!c && !b && !tl && !Number(String(h.value || '').replace(/[^0-9.]/g, ''))) return null;
  return { lang: page.lang, title: page.title, sub: page.sub,
    hero: { label: h.label, value: h.value, unit: h.unit, note: h.note, dir: h.dir, side: (h.side || []).slice(0, 3), spark: (h.spark || []).slice(-30) },
    // cash, collections, pending: the stages donut and every ranking on the page, one scene each
    stack: (function () { var st = page.b.filter(function (x) { return x && x.k === 'stack' && !x.pay; })[0]; return st ? { t: st.t, parts: (st.parts || []).slice(0, 7), rows: (st.rows || []).slice(0, 3) } : null; })(),
    ranks: v ? null : page.b.filter(function (x) { return x && x.k === 'bars' && (x.items || []).length; }).slice(0, 5)
      .map(function (x) { return { t: x.t, n: x.n || '', q: x.q ? 1 : 0, items: x.items.slice(0, 10).map(function (y) { return [y[0], y[1]]; }) }; }),
    tiles: tl ? (tl.items || []).slice(0, 6).map(function (x) { return [x[0], x[1], x[2] || '', x[3] || '']; }) : null,
    cols: c ? { t: c.t, items: (c.items || []).slice(-31).map(function (x) { return [x[0], x[1]]; }) } : null,
    months: v && cs.length > 1 ? { t: cs[1].t, items: (cs[1].items || []).slice(-12).map(function (x) { return [x[0], x[1], x[2] || 0]; }) } : null,
    qty: v && v.prod && v.prod.length ? { units: v.units, n: v.prodN, items: v.prod } : null,
    cities: v && v.cities && v.cities.length > 1 ? v.cities : null,
    best: v && v.best && v.best.length > 1 ? v.best : null, worst: v && v.worst && v.worst.length ? v.worst : null,
    active: v ? v.active : 0, idle: v ? v.idle : 0,
    mweek: w && w.mweek ? w.mweek : null, heat: w && w.heat ? w.heat : null, heat2: w && w.heat2 ? w.heat2 : null,
    cal: c && c.cal && (c.items || []).length >= 28 ? { t: c.cal.t, d0: c.cal.d0, wd: c.cal.wd, items: (c.items || []).slice(-30).map(function (x) { return Number(x[1] || 0); }) } : null,
    pay: v && v.pay && v.pay.parts.length > 1 ? v.pay : null, dow: w && w.dow ? w.dow : null, dowProd: v && v.dowProd ? v.dowProd : null, week: w && w.week ? w.week : null,
    eq: find('eq') ? { t: find('eq').t, rows: (find('eq').rows || []).slice(0, 8) } : null,
    periods: find('periods') ? { t: find('periods').t, n: find('periods').n, items: (find('periods').items || []).slice(0, 3) } : null,
    bars: null };
}
function waVideoQueue_(to, user, intent, page) {
  return false;   // videos off (2026-12-16, the owner: "if it will create problem dont go with it"): drawing one ties up the server
  if (WA_VIDEO_INTENTS_.indexOf(intent) < 0) return false;
  var spec = waVideoSpec_(page); if (!spec) return false;
  try {
    // once per report, language and place every 10 minutes (2026-12-16, the owner asked in Arabic then English and
    // got one video: the key used to ignore both)
    var vc = CacheService.getScriptCache(), vk = 'wavid_' + user.id + '_' + intent + '_' + waHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, [spec.lang, spec.title, spec.sub].join('|'))).slice(0, 12);
    if (vc.get(vk)) return false;
    vc.put(vk, '1', 600);
  } catch (eC) {}
  (WA_VID_JOBS_ = WA_VID_JOBS_ || []).push({ to: String(to), spec: spec, caption: '🎬 ' + String(spec.title || '') });
  return true;
}
// called by the server once the video is made and served at e.link
function waSendVideo_(e) {
  if (!e || !e.to || !/^https:\/\//.test(String(e.link || ''))) return { ok: false, error: 'invalid_input' };
  return waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(e.to), type: 'video',
    video: { link: String(e.link), caption: waCut_(e.caption || '', 1024) } });
}
// put in front of a transcribed voice note, so the assistant reads past small transcription slips
var WA_AI_VOICE_TAG_ = 'voice note, transcribed automatically; read past small transcription errors';
var WA_AI_T_ = {
  ar: { wait: '🔎 لحظة، أبحث في بيانات النظام وأجهّز لك الرد…', fail: 'تعذّر تجهيز الرد الآن. جرّب مرة أخرى بعد قليل، أو أرسل 0 للقائمة.',
    hint: '💬 أو اسألني أي سؤال عن بياناتك بكلماتك، مثل: «كيف كانت مبيعات الرياض هذا الأسبوع مقارنة بالأسبوع الماضي؟»',
    listen: '🎧 وصلتني رسالتك الصوتية، أستمع إليها وأجهّز لك الرد…',
    slip: '🧾 وصلني إيصال الإيداع، أراجعه وأجهّز لك الإيداع للتأكيد…', noSlip: 'لتسجيل إيداع أرفق الإيصال من التطبيق.',
    noVoice: 'الرسائل الصوتية غير مفعّلة حالياً. اكتب سؤالك من فضلك، أو أرسل 0 للقائمة.',
    off: '🤖 المساعد الذكي غير مفعّل حالياً، لذلك لا أستطيع الإجابة عن الأسئلة الحرة. يفعّله المسؤول من الإدارة › الإعدادات › واتساب. إلى ذلك الحين اختر من القائمة، أو اكتب اسم مدينة أو فرع لمبيعاته.',
    voiceFail: 'لم أتمكن من فهم الرسالة الصوتية. جرّب مرة أخرى بصوت أوضح، أو اكتب سؤالك.' },
  en: { wait: '🔎 One moment, I am looking through the system and preparing your answer…', fail: 'I could not prepare the answer just now. Please try again shortly, or send 0 for the menu.',
    hint: '💬 Or ask me anything about your data in your own words, e.g. "How did Riyadh sell this week against last week?"',
    listen: '🎧 Got your voice message, listening and preparing your answer…',
    slip: '🧾 Got your bank slip, checking it and preparing the deposit for you to confirm…', noSlip: 'To record a deposit, attach the slip in the app.',
    noVoice: 'Voice messages are not switched on yet. Please type your question, or send 0 for the menu.',
    off: '🤖 The smart assistant is not switched on yet, so I cannot answer free questions. An admin turns it on in Admin › Settings › WhatsApp. Until then pick from the menu, or send a city or branch name for its sales.',
    voiceFail: 'I could not make out the voice message. Please try again a little clearer, or type your question.' },
  ur: { wait: '🔎 ایک لمحہ، میں سسٹم میں دیکھ کر آپ کا جواب تیار کر رہا ہوں…', fail: 'ابھی جواب تیار نہیں ہو سکا۔ تھوڑی دیر بعد دوبارہ کوشش کریں، یا مینو کے لیے 0 بھیجیں۔',
    hint: '💬 یا اپنے ڈیٹا کے بارے میں اپنے الفاظ میں کچھ بھی پوچھیں، جیسے: «اس ہفتے ریاض کی فروخت پچھلے ہفتے کے مقابلے میں کیسی رہی؟»',
    listen: '🎧 آپ کا صوتی پیغام مل گیا، سن کر جواب تیار کر رہا ہوں…',
    slip: '🧾 بینک رسید مل گئی، جانچ کر جمع تصدیق کے لیے تیار کر رہا ہوں…', noSlip: 'جمع درج کرنے کے لیے رسید ایپ میں لگائیں۔',
    noVoice: 'صوتی پیغامات ابھی فعال نہیں ہیں۔ براہ کرم اپنا سوال لکھیں، یا مینو کے لیے 0 بھیجیں۔',
    off: '🤖 اسمارٹ اسسٹنٹ ابھی فعال نہیں ہے، اس لیے میں آزاد سوالوں کا جواب نہیں دے سکتا۔ ایڈمن اسے ایڈمن › سیٹنگز › واٹس ایپ میں فعال کرتا ہے۔ تب تک مینو سے انتخاب کریں، یا کسی شہر یا برانچ کا نام بھیجیں۔',
    voiceFail: 'صوتی پیغام سمجھ نہیں آیا۔ ذرا صاف آواز میں دوبارہ بھیجیں، یا اپنا سوال لکھیں۔' }
};
function waAiT_(lang) { return WA_AI_T_[lang] || WA_AI_T_.en; }
function waAiOn_(c) { c = c || waProps_(); return !!(c.ai && c.aiKey && waCanSend_(c)); }
function waVoiceOn_(c) { c = c || waProps_(); return !!(waAiOn_(c) && c.sttKey); }
// What the server needs to fetch a voice note from Meta and transcribe it. Called only by the server's
// queue (runGs), never through route_; empty when voice is off.
function waMediaCreds_() {
  var c = waProps_();
  if (!waCanSend_(c)) return { ok: false, error: 'off' };
  return { ok: true, token: c.token, graph: WA_GRAPH_ };
}
var WA_SLIP_SEC_ = 6 * 3600;
// the slip downloaded by the server (job.b64): kept like the app's own upload (one use, only by this person), then the
// assistant is asked to offer the deposit (the server queues that answer with job.note)
function waSlipIn_(job) {
  var user = null;
  readSheetRO_(SHEETS.USERS).forEach(function (u) { if (u && u.id === job.userId && u.active !== false) user = u; });
  if (!user || waNumber_(user.phone) !== waNumber_(job.from)) return { ok: false, error: 'no_user' };
  var ext = /pdf/i.test(job.mime) ? 'pdf' : /png/i.test(job.mime) ? 'png' : 'jpg';
  var up = actionUploadEntryPhoto_({ fileBase64: String(job.b64 || ''), fileName: job.name || ('bank-slip-whatsapp.' + ext), fileMime: job.mime || 'image/jpeg' }, user);
  if (!up || !up.ok) return { ok: false, error: up && up.error || 'failed' };
  try { CacheService.getScriptCache().put('waslip_' + user.id, JSON.stringify({ fileId: up.fileId, at: Date.now() }), WA_SLIP_SEC_); } catch (eC) {}
  logAudit_('whatsapp_slip', user.id, 'slip received ' + up.fileId);
  return { ok: true, fileId: up.fileId };
}
function waVoiceCreds_() {
  var c = waProps_();
  if (!waVoiceOn_(c)) return { ok: false, error: 'off' };
  return { ok: true, token: c.token, graph: WA_GRAPH_, key: c.sttKey };
}

// Does this message go to the assistant? Free text the menu did not understand (not a greeting), or a
// longer question even when it names a menu word ("compare Riyadh's sales this week with last week").
var WA_GREET_RE_ = /^(hi|hello|hey|menu|help|start|السلام عليكم|سلام|مرحبا|اهلا|أهلا|هلا|القائمة|قائمة|مساعدة|ہیلو|مینو|مدد)[\s!.؟?]*$/i;
// A real question, whether or not the assistant is on: not a tap, a digit, a greeting or stop/start/full.
// A menu word alone ("sales", "المبيعات") stays with the menu; three words or more with a menu word
// ("compare Riyadh with Jeddah") is a question (the owner, 2026-12-08: the assistant never ran).
function waIsQuestion_(intent, text, tap) {
  if (tap) return false;
  var s = String(text || '').trim();
  if (s.length < 4 || /^[\s0-9٠-٩۰-۹]+$/.test(s)) return false;
  if (intent === 'stop' || intent === 'start' || intent === 'full') return false;
  if (intent === 'help') return !WA_GREET_RE_.test(s);
  return s.split(/\s+/).length >= 3;
}
function waAiWanted_(c, intent, text, tap) {
  return waAiOn_(c) && waIsQuestion_(intent, text, tap);
}
// ---------- Meta's 1,000 free messages a month, and who may use the bot (2026-12-28, the owner) ----------
// Since 1 Oct 2026 Meta delivers 1,000 service messages a month free and, with no payment method, nothing after them.
// The server hands over Meta's own delivery reports, a minute's worth at a time (server.mjs waCountLater); each is
// checked against its signature here, then counted. WA_USED = {m: 'yyyy-mm', n, by: {userId: n}, since, warned}.
var WA_FREE_ = 1000, WA_WARN_AT_ = [800, 950];
function waUsed_() {
  var o = null; try { o = JSON.parse(scriptProps_().WA_USED || 'null'); } catch (e) { o = null; }
  var m = todayRiyadh_().slice(0, 7);
  return o && o.m === m ? o : { m: m, n: 0, by: {}, since: o ? m + '-01' : todayRiyadh_(), warned: 0 };
}
function waCountHooks_(e) {
  var c = waProps_(), u = waUsed_(), add = 0, phones = null;
  (e && Array.isArray(e.calls) ? e.calls : []).forEach(function (k) {
    try {
      if (!waSignatureOk_(String(k.text || ''), String(k.sig || ''), c.appSecret)) return;
      (JSON.parse(k.text).entry || []).forEach(function (en) { (en.changes || []).forEach(function (ch) {
        var v = ch && ch.value; if (!v || !Array.isArray(v.statuses)) return;
        if (c.phoneId && v.metadata && v.metadata.phone_number_id && String(v.metadata.phone_number_id) !== String(c.phoneId)) return;
        v.statuses.forEach(function (st) {
          // Meta prices a message once, on its "delivered" report, or on "read" when it skips that one
          var pr = st && st.pricing;
          if (!st || !(st.status === 'delivered' || (st.status === 'read' && pr)) || (pr && pr.category && pr.category !== 'service')) return;
          add++;
          if (!phones) { phones = Object.create(null); readSheetRO_(SHEETS.USERS).forEach(function (x) { if (x && x.active !== false && x.phone) phones[waNumber_(x.phone)] = x.id; }); }
          var id = phones[waNumber_(st.recipient_id)] || 'other'; u.by[id] = Number(u.by[id] || 0) + 1;
        });
      }); });
    } catch (err) { /* one bad report never loses the others */ }
  });
  if (!add) return { ok: true, added: 0, n: u.n };
  u.n += add;
  var lv = WA_WARN_AT_.filter(function (x) { return u.n >= x && Number(u.warned || 0) < x; }).pop();
  if (lv) u.warned = lv;
  setScriptProp_('WA_USED', JSON.stringify(u));
  if (lv) try { waUsedMail_(u); } catch (eM) { console.error('whatsapp use mail: ' + eM); }
  return { ok: true, added: add, n: u.n, warned: lv || undefined };
}
var WA_USED_T_ = {
  ar: { s: 'واتساب: استُخدمت {n} من 1000 رسالة مجانية هذا الشهر', b: 'بعد 1000 رسالة تتوقف ميتا عن توصيل ردود المساعد حتى أول الشهر القادم. يمكنك اختيار من يستخدم المساعد من: الإدارة ← الإعدادات ← واتساب.', btn: 'افتح النظام' },
  en: { s: 'WhatsApp: {n} of the 1,000 free messages used this month', b: 'After 1,000, Meta stops delivering the chatbot\'s answers until the first of next month. You can choose who uses the chatbot in Admin, Settings, WhatsApp.', btn: 'Open the system' },
  ur: { s: 'واٹس ایپ: اس مہینے 1000 مفت پیغامات میں سے {n} استعمال ہو گئے', b: '1000 کے بعد میٹا اگلے مہینے کی پہلی تاریخ تک جواب پہنچانا بند کر دیتا ہے۔ ایڈمن، سیٹنگز، واٹس ایپ میں منتخب کریں کہ کون استعمال کرے۔', btn: 'سسٹم کھولیں' } };
function waUsedMail_(u) {
  readSheetRO_(SHEETS.USERS).filter(function (x) { return x && x.role === 'admin' && x.active !== false && x.email; }).forEach(function (x) {
    var lang = userLang_(x), T = WA_USED_T_[lang] || WA_USED_T_.en, rtl = lang !== 'en', P = PAPER_MAIL_T_[lang] || PAPER_MAIL_T_.en, sub = fill_(T.s, { n: u.n }), F = mailFont_(rtl), D = ' dir="' + P.dir + '"';
    var html = mailOpen_(lang, P.dir, sub, T.b, 600) + mailBrand_(P.org, P.app, DEFAULT_APP_URL, rtl) + '<tr><td class="m-px"' + D + ' style="padding:26px 30px 0;text-align:' + (rtl ? 'right' : 'left') + ';font-family:' + F + ';"><div class="m-ink m-h1" style="font-size:23px;line-height:1.45;font-weight:bold;color:' + MAIL_.INK + ';">' + htmlEsc_(sub) + '</div><div class="m-body" style="font-size:15px;line-height:1.8;color:' + MAIL_.BODY + ';margin-top:12px;">' + htmlEsc_(T.b) + '</div></td></tr><tr><td class="m-px" style="padding:24px 30px 0;">' + mailButton_(T.btn, DEFAULT_APP_URL, rtl) + '</td></tr>' + mailClose_({ rtl: rtl, why: '', foot: P.foot, width: 600 });
    sendMail_(x.email, sub, sub + '\n\n' + T.b + '\n\n' + DEFAULT_APP_URL, html);
  });
}
// null: everyone with a phone on their account. A list: those people only.
function waBotUsers_() { var v = scriptProps_().WA_BOT_USERS; if (!v) return null; try { var a = JSON.parse(v); return Array.isArray(a) ? a.map(String) : null; } catch (e) { return null; } }
function waBotAllowed_(id) { var l = waBotUsers_(); return !l || l.indexOf(String(id)) >= 0; }
// Admin > Settings: this month's use, and who may use the bot. data.users: null (everyone) or a list of ids.
function actionAdminWhatsAppUse_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var d = req.data || {}, all = readSheetRO_(SHEETS.USERS).filter(function (x) { return x && x.active !== false && waNumber_(x.phone); });
  if (hasOwn_(d, 'users')) {
    if (d.users !== null && !Array.isArray(d.users)) return { ok: false, error: 'invalid_input' };
    var was = waBotUsers_(), ok = all.map(function (x) { return String(x.id); }), now = d.users === null ? null : d.users.map(String).filter(function (id, i, a) { return ok.indexOf(id) >= 0 && a.indexOf(id) === i; });
    if (JSON.stringify(was) !== JSON.stringify(now)) {
      setScriptProp_('WA_BOT_USERS', now ? JSON.stringify(now) : '');
      logAudit_('whatsapp_bot_people', user.id, now ? now.length + ' chosen: ' + now.join(',').slice(0, 1500) : 'everyone');
    }
  }
  var u = waUsed_(), from = new Date(todayRiyadh_().slice(0, 7) + '-01T00:00:00+03:00').getTime(), asks = Object.create(null), pick = waBotUsers_();
  readSheetRO_(SHEETS.AUDIT).forEach(function (a) { if (a && a.action === 'whatsapp_bot' && a.userId && new Date(a.at || a.createdAt || 0).getTime() >= from) asks[a.userId] = (asks[a.userId] || 0) + 1; });
  return { ok: true, month: u.m, used: u.n, free: WA_FREE_, since: u.since, users: pick, other: Number(u.by.other || 0),
    people: all.map(function (x) { return { id: x.id, name: x.name, role: x.role, sent: Number(u.by[x.id] || 0), asked: asks[x.id] || 0 }; }) };
}
// What the server logs at start: booleans only, never a key
function waStatus_() {
  var c = waProps_();
  var out = { ok: true, send: !!waCanSend_(c), bot: !!c.bot, ai: !!c.ai, aiKey: !!c.aiKey, voiceKey: !!c.sttKey, aiOn: waAiOn_(c), voiceOn: waVoiceOn_(c) };
  // what Meta says about the number (2026-12-14: messages stopped arriving with one grey tick): no key is returned
  if (c.token && c.phoneId) try {
    var r = UrlFetchApp.fetch(WA_GRAPH_ + encodeURIComponent(c.phoneId) + '?fields=status,quality_rating,code_verification_status,name_status,platform_type,messaging_limit_tier,account_mode,is_official_business_account,health_status', { headers: { Authorization: 'Bearer ' + c.token }, muteHttpExceptions: true });
    var j = {}; try { j = JSON.parse(r.getContentText() || '{}'); } catch (e2) {}
    out.meta = { http: r.getResponseCode(), status: j.status, quality: j.quality_rating, verified: j.code_verification_status, name: j.name_status, platform: j.platform_type, tier: j.messaging_limit_tier, mode: j.account_mode,
      health: j.health_status ? { can: j.health_status.can_send_message, issues: (j.health_status.entities || []).map(function (x) { return x.entity_type + ':' + x.can_send_message + ':' + ((x.errors || []).map(function (er) { return er.error_code + ' ' + er.error_description; }).join('|')); }) } : undefined,
      error: j.error ? j.error.code + ' ' + j.error.message : undefined };
  } catch (e) { out.meta = { failed: String(e && e.message || e).slice(0, 120) }; }
  return out;
}

var WA_AI_PLACE_ = { type: 'string', description: 'Optional city or branch name exactly as the person wrote it (any language). Leave out for everything the person may see.' };
// ---------- Every other read-only report, as assistant tools (2026-12-09, the owner: "add all the tools") ----------
// Each entry: the action it calls (the same one the app's screen calls, with the same role checks), how the tool's
// input becomes the request, and optionally the list to sort. The answer goes through waAiShrink_.
var WA_AI_PERIOD_ = { date_from: { type: 'string', description: 'YYYY-MM-DD' }, date_to: { type: 'string', description: 'YYYY-MM-DD' } };
var WA_AI_READS_ = {
  red_flags: { f: function (r, u) { return actionRedFlags_(r, u); }, d: 'Red flags: for every person (collectors first in importance) the money still pending with them: cash held and not passed on or banked, handovers waiting for them to receive, entries not handed over, each with how long it has waited and red/amber against the alert thresholds. Company-wide roles see everyone, an area manager his area, anyone else themselves.', p: {} },
  customer_balances: { f: function (r, u) { return actionCustomerBalances_(r, u); }, d: 'Credit customers: what each owes (credit sales and fees), what they paid in cash and by bank, the balance, last sale and last payment, invoices. Company-wide roles only. Sorted by balance, largest first.', p: {}, sort: ['balances', 'balance'] },
  customer_statement: { f: function (r, u) { return actionCustomerStatement_(r, u); }, d: 'One credit customer\'s statement over a period: opening balance, every sale, fee and payment with running balance, closing balance. Give the customer name or number as written.', p: { customer: { type: 'string' }, date_from: WA_AI_PERIOD_.date_from, date_to: WA_AI_PERIOD_.date_to }, req: ['customer'] },
  customer_payments: { f: function (r, u) { return actionListCustomerPayments_(r, u); }, d: 'Payments received from credit customers (cash or bank), optionally for one customer.', p: { customer: { type: 'string' } } },
  invoices: { f: function (r, u) { return actionListInvoices_(r, u); }, d: 'Customer invoices issued, optionally for one customer.', p: { customer: { type: 'string' } } },
  stock_counts: { f: function (r, u) { return actionListStockCounts_(r, u); }, d: 'Physical stock counts: each count with its branch, day, status in the approval chain (area manager, operations, finance), lines and the differences found (gain or loss).', p: { date_from: WA_AI_PERIOD_.date_from, date_to: WA_AI_PERIOD_.date_to, place: 'WA_AI_PLACE_' } },
  purchases_status: { f: function (r, u) { return actionPurchaseDayStatus_(r, u); }, d: 'Whether a branch recorded its purchases (gas refills, cylinders) for a day: entered, none, put off or missing, and any older day put off past its time.', p: { date: { type: 'string', description: 'YYYY-MM-DD, default yesterday' }, place: 'WA_AI_PLACE_' }, req: ['place'] },
  bank_reconciliation: { f: function (r, u) { return actionReconciliationSummary_(r, u); }, d: 'Bank reconciliation: deposits matched to the bank statement, deposits not yet seen at the bank, bank lines with no deposit behind them.', p: {} },
  risk_register: { f: function (r, u) { return actionListRiskItems_(r, u); }, d: 'The risk and complaints register: safety concerns, customer complaints and other issues with severity, status and dates. status: open, in_progress, resolved or leave out for all.', p: { status: { type: 'string' } }, list: 'items' },
  shortfalls: { f: function (r, u) { return actionShortfallByEntrant_(r, u); }, d: 'Cash shortfalls and overages found when handovers were received, attributed to the person who entered the cash, for a period and place.', p: { date_from: WA_AI_PERIOD_.date_from, date_to: WA_AI_PERIOD_.date_to, place: 'WA_AI_PLACE_' } },
  held_cash_trend: { f: function (r, u) { return actionHeldCashTrend_(r, u); }, d: 'Cash held in the chain (received but not passed on or banked) day by day over a period, with who holds it.', p: { date_from: WA_AI_PERIOD_.date_from, date_to: WA_AI_PERIOD_.date_to, place: 'WA_AI_PLACE_' } },
  compare_periods: { f: function (r, u) { return actionDashboardComparison_(r, u); }, d: 'A period against the period of the same length before it, company-wide or for a place: sales, cash, deposits, per branch, with changes.', p: { date_from: WA_AI_PERIOD_.date_from, date_to: WA_AI_PERIOD_.date_to, place: 'WA_AI_PLACE_' } },
  data_health: { f: function (r, u) { return actionDataHealthCheck_(r, u); }, d: 'The system\'s data health check: broken links, stuck handovers, stock below zero, batches below zero and other inconsistencies, by kind. Admin and finance.', p: {} },
  cost_report: { f: function (r, u) { return actionCostReport_(r, u); }, d: 'Operating costs month by month (salaries, rent, fuel, maintenance, depreciation, head office and every cost type) by car, store, branch, area and city, plus expenses paid from the takings and commissions. Admin, finance and the accountant. Months as YYYY-MM, at most 36.', p: { month_from: { type: 'string', description: 'YYYY-MM' }, month_to: { type: 'string', description: 'YYYY-MM' } } },
  audit_log: { f: function (r, u) { return actionListAudit_(r, u); }, d: 'The audit trail: who did what and when in the system (sign-ins, entries, handovers, approvals, settings changes, cancellations). Filter by period and a word.', p: { date_from: WA_AI_PERIOD_.date_from, date_to: WA_AI_PERIOD_.date_to, q: { type: 'string' } } },
  area_batches: { f: function (r, u) { return actionListAreaBulkBatches_(r, u); }, d: 'Area managers\' uploaded day batches and where each stands with the deputy (pending, approved, rejected with the reason, resubmitted).', p: { status: { type: 'string' } } }
};
function waAiReadDefs_() {
  return Object.keys(WA_AI_READS_).map(function (k) {
    var t = WA_AI_READS_[k], props = {};
    Object.keys(t.p).forEach(function (pk) { props[pk] = t.p[pk] === 'WA_AI_PLACE_' ? WA_AI_PLACE_ : t.p[pk]; });
    return { name: k, description: t.d, input_schema: { type: 'object', properties: props, required: t.req || [] } };
  });
}
// a credit customer by name or number, as the person wrote it
function waAiCustomer_(q) {
  q = String(q || '').trim();
  if (!q) return null;
  var n = normalizeName_(q), hit = null, part = null;
  readSheetRO_(SHEETS.CUSTOMERS).forEach(function (c) {
    if (!c || !c.id || hit) return;
    var cn = normalizeName_(c.name || '');
    if (String(c.code || '').toUpperCase() === q.toUpperCase() || cn === n) hit = c;
    else if (!part && n.length >= 3 && cn.indexOf(n) >= 0) part = c;
  });
  return hit || part;
}
// a report's answer made small enough for the model: lists cut to 30, no contact details, ids given their names
function waAiShrink_(v, nm, depth) {
  depth = depth || 0;
  if (v == null) return v;
  if (typeof v === 'number') return Math.round(v * 100) / 100;
  if (typeof v === 'string') return v.length > 200 ? v.slice(0, 200) + '…' : v;
  if (typeof v !== 'object') return v;
  if (depth > 4) return Array.isArray(v) ? '[' + v.length + ' items]' : '{…}';
  if (Array.isArray(v)) {
    var a = v.slice(0, 30).map(function (x) { return waAiShrink_(x, nm, depth + 1); });
    if (v.length > 30) a.push('… and ' + (v.length - 30) + ' more');
    return a;
  }
  var o = {};
  Object.keys(v).forEach(function (k) {
    if (/email|iqama|phone|password|salt|token|hash|secret|base64|fileId|photo/i.test(k)) return;
    var x = v[k];
    if (x == null || x === '') return;
    o[k] = waAiShrink_(x, nm, depth + 1);
    if (typeof x === 'string' && x) {
      if (/(^u|U)serId$|^(from|to|entered|created|confirmed|uploaded|voided|decided)(By|UserId)$/.test(k) && nm.users[x]) o[k.replace(/(Id|By)$/, '') + 'Name'] = nm.users[x];
      else if (k === 'locationId' && nm.locs[x]) o.branch = nm.locs[x];
      else if (k === 'clusterId' && nm.areas[x]) o.area = nm.areas[x];
      else if (k === 'customerId' && nm.custs[x]) o.customer = nm.custs[x];
    }
  });
  return o;
}
function waAiNameMaps_(lang) {
  var m = { users: Object.create(null), locs: Object.create(null), areas: Object.create(null), custs: Object.create(null) };
  readSheetRO_(SHEETS.USERS).forEach(function (u) { if (u && u.id) m.users[u.id] = u.name || ''; });
  readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) { if (l && l.id) m.locs[l.id] = waTrName_(l.name || '', lang); });
  readSheetRO_(SHEETS.CLUSTERS).forEach(function (c) { if (c && c.id) m.areas[c.id] = waTrName_(c.name || '', lang); });
  readSheetRO_(SHEETS.CUSTOMERS).forEach(function (c) { if (c && c.id) m.custs[c.id] = c.name || ''; });
  return m;
}
function waAiRead_(user, name, inp, place, lang) {
  var t = WA_AI_READS_[name], req = {};
  if (inp.date_from) req.dateFrom = String(inp.date_from).slice(0, 10);
  if (inp.date_to) req.dateTo = String(inp.date_to).slice(0, 10);
  if (inp.month_from) req.monthFrom = String(inp.month_from).slice(0, 7);
  if (inp.month_to) req.monthTo = String(inp.month_to).slice(0, 7);
  if (inp.status) req.status = String(inp.status).slice(0, 30);
  if (inp.q) req.q = String(inp.q).slice(0, 80);
  if (name === 'purchases_status') req.date = waAiDay_(inp.date) || yesterdayRiyadh_();
  if (name === 'audit_log') req.limit = 60;
  if (name === 'cost_report' && !req.monthFrom) { req.monthTo = req.monthTo || todayRiyadh_().slice(0, 7); req.monthFrom = req.monthTo; }
  if (place) {
    if (place.locationId) req.locationId = place.locationId;
    else if (place.clusterId) req.clusterId = place.clusterId;
    else if (place.city) req.city = place.city;
    if (t.p.place === undefined) return { error: 'this report is not filtered by place; ask without one' };
  }
  if (inp.customer) {
    var cu = waAiCustomer_(inp.customer);
    if (!cu) return { error: 'customer_not_found: no customer called "' + String(inp.customer).slice(0, 60) + '"' };
    req.customerId = cu.id;
  }
  var r = t.f(req, user);
  if (!r) return { error: 'unavailable' };
  if (r.ok === false) return { error: String(r.error || 'failed') };
  if (t.sort && Array.isArray(r[t.sort[0]])) {
    var sk = t.sort[1];
    r[t.sort[0]] = r[t.sort[0]].slice().sort(function (a, b) { return Number(b && b[sk] || 0) - Number(a && a[sk] || 0); });
  }
  delete r.ok;
  return { data: waAiShrink_(r, waAiNameMaps_(lang)) };
}
var WA_AI_TOOLS_ = waAiReadDefs_().concat([
  { name: 'sales_report', description: 'Sales and the cash-owed ledger for a date range, as this person may see them (their branch, their area, or the whole company). Returns gross sales, cash, card (POS), credit, every deduction and addition, what was deposited at source, the net cash owed, units sold per product and sales per branch. Call it twice to compare two periods.',
    input_schema: { type: 'object', properties: { date_from: { type: 'string', description: 'YYYY-MM-DD' }, date_to: { type: 'string', description: 'YYYY-MM-DD, at most 366 days after date_from' }, place: WA_AI_PLACE_ }, required: ['date_from', 'date_to'] } },
  { name: 'collections', description: 'Cash collection requests (area manager to collector) made in a date range: total sent, deposited at the bank, remaining, where the remaining cash sits by stage, plus every request not banked yet by collector and by branch.',
    input_schema: { type: 'object', properties: { date_from: { type: 'string', description: 'YYYY-MM-DD' }, date_to: { type: 'string', description: 'YYYY-MM-DD' }, place: WA_AI_PLACE_ }, required: ['date_from', 'date_to'] } },
  { name: 'sales_by_month', description: 'Sales month by month for the last N months (2 to 24, the current month to yesterday), as this person may see them: per month gross sales, cash left to hand over and units sold, plus the totals. Use it for monthly trends, best and worst months, and month-on-month change.',
    input_schema: { type: 'object', properties: { months: { type: 'integer', description: '2 to 24, default 12' }, place: WA_AI_PLACE_ }, required: [] } },
  { name: 'my_cash', description: 'This person\'s own cash right now: cash held, handovers waiting for them to receive, disputes, and (for company-wide roles) the cash not deposited yet across the company.',
    input_schema: { type: 'object', properties: {} } },
  { name: 'pending_actions', description: 'What is waiting on this person in the app right now (handovers to confirm, requests to approve, deposits due and the like), with counts and amounts.',
    input_schema: { type: 'object', properties: {} } },
  { name: 'branches_without_entries', description: 'Active branches that entered nothing on a given day. Company-wide roles, area managers (their area) and branch managers (their branch) only.',
    input_schema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['date'] } },
  // the smarter assistant (the owner, 2026-12-08: "the biggest function and most creative")
  { name: 'daily_sales', description: 'Sales day by day for a date range of at most 92 days, as this person may see them: every day with its weekday (zero on a day with no sales), plus the best and worst day, the average per day and the average per weekday. Use it for trends, spikes and drops, weekday patterns and "which day".',
    input_schema: { type: 'object', properties: { date_from: { type: 'string', description: 'YYYY-MM-DD' }, date_to: { type: 'string', description: 'YYYY-MM-DD' }, place: WA_AI_PLACE_ }, required: ['date_from', 'date_to'] } },
  { name: 'stock_now', description: 'Stock on hand right now per branch and item (cylinders full and empty), as this person may see it: lines below zero first (a purchase or refill not recorded), then the rest. Stock roles only.',
    input_schema: { type: 'object', properties: { place: { type: 'string', description: 'Optional branch name exactly as the person wrote it.' } } } },
  { name: 'profit_report', description: 'Profitability for a date range (admin, finance and accountant only): net sales before VAT, cost of goods, gross margin, the car and store costs, contribution margin, overheads and net profit with margins in %, plus the most and least profitable branches. Months without the ledger yet are estimated, and the result says so.',
    input_schema: { type: 'object', properties: { date_from: { type: 'string', description: 'YYYY-MM-DD' }, date_to: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['date_from', 'date_to'] } },
  { name: 'send_chart', description: 'Send the person a chart picture on WhatsApp, drawn in the company\'s style, together with your text answer. Use it when a picture says it better: a ranking (kind bars: branches, products, collectors) or a series in time order (kind columns: days or months). Every value MUST come from a tool result in this conversation. One chart per answer.',
    input_schema: { type: 'object', properties: {
      kind: { type: 'string', enum: ['bars', 'columns'] },
      title: { type: 'string', description: 'Short title in the reply language' },
      subtitle: { type: 'string', description: 'The period and place, e.g. "1 - 7 Dec 2026, Riyadh"' },
      unit: { type: 'string', description: 'What the values are in, in the reply language: SAR, units, ...' },
      items: { type: 'array', description: 'bars: at most 15 [label, value] pairs, largest first. columns: at most 31 [label, value] pairs in time order, labels short (e.g. "07.12" or "Nov").', items: { type: 'array', items: {} } },
      note: { type: 'string', description: 'Optional one-line note under the chart, e.g. the total or the average' }
    }, required: ['kind', 'title', 'items'] } },
  { name: 'outlook', description: 'A short outlook and recommendations from the last five weeks of history, as this person may see it: the last 7 days against the 7 before, the expected sales today (average of the same weekday), the month-end forecast, how tomorrow\'s weekday usually compares, the branch with the biggest week-on-week drop or rise, cash held, pending items, cash not deposited and branches that entered nothing yesterday. Includes ready-made outlook and recommendation lines. Use it to ground the outlook and recommendations every answer ends with.',
    input_schema: { type: 'object', properties: { place: WA_AI_PLACE_ } } },
  { name: 'search', description: 'Search the live system for anything by a word, a name or a number: day entries (transaction numbers), handovers and deposits (HLC/HCL/HCC/DEP numbers, bank references), customers, branches and areas, products, and (admin only) users. Returns up to 8 hits per kind with their ids, numbers, names, amounts, dates and status, as this person may see them. Use it first when the person names a number, a customer or something you cannot place.',
    input_schema: { type: 'object', properties: { q: { type: 'string', description: 'the word or number, as written' } }, required: ['q'] } },
  { name: 'track', description: 'The full journey of one day entry, handover/request or area batch: every step from entry to the bank (handed over, received, approved, returned, disputed, deposited, reconciled) with who, when and amounts. Give the id from search or handovers, or a handover number such as HCL-0123.',
    input_schema: { type: 'object', properties: { type: { type: 'string', enum: ['entry', 'handoff', 'batch'] }, id: { type: 'string' } }, required: ['type', 'id'] } },
  { name: 'handovers', description: 'Handovers and collection requests of the last 15 days and everything still open, as this person may see them: number, kind, from and to, branch, amount (hidden while this person must count it blind), day, status, and whether it waits on this person (can_confirm: they are the receiver; can_approve: they may approve it as deputy). status "open" (default) or "all".',
    input_schema: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'all'] }, place: WA_AI_PLACE_ }, required: [] } },
  { name: 'who_runs', description: 'Who runs a branch or an area: the branch manager, the branch\'s collector and the area manager (names only). For managers, collectors and company-wide roles.',
    input_schema: { type: 'object', properties: { place: WA_AI_PLACE_ }, required: ['place'] } },
  { name: 'propose_action', description: 'Prepare an action in the app for this person and send them Confirm / Cancel buttons; nothing happens until they tap Confirm. confirm_receipt: they received the cash of a handover sent to them (amount = what they counted; required when the system asks for blind counting, otherwise optional and the declared amount is used). approve_request: the deputy (or admin standing in) approves an area manager\'s collection request waiting for the deputy. record_deposit: the person banks the collector cash they hold; needs the bank slip photo they sent in this chat, the amount banked (it must equal the cash they hold; check my_cash) and the bank reference written on the slip (read it from the person; ask if missing). Only for handovers where handovers says can_confirm or can_approve. After calling it, tell the person in one or two lines to tap Confirm; never say the action is done.',
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: ['confirm_receipt', 'approve_request', 'record_deposit'] }, handoff_id: { type: 'string', description: 'id or number from handovers (not for record_deposit)' }, amount: { type: 'number', description: 'SAR counted, for confirm_receipt; SAR banked, for record_deposit' }, bank_reference: { type: 'string', description: 'the bank reference on the slip, for record_deposit' } }, required: ['action'] } }
]);

function waAiDay_(s) { s = String(s || '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T12:00:00Z').getTime()) ? s : ''; }
// ---------- Files on request (the owner, 2026-12-16): Excel or PDF of any data tool, made from the live data ----------
// The assistant names a data tool and its inputs; this runs that tool for the person (same rights), turns its result into
// a summary and tables, and the server builds the file after the answer and sends it as a WhatsApp document.
// The figures come from the system, never from the model's text.
var WA_FILE_SKIP_ = { send_chart: 1, propose_action: 1, send_file: 1, remember: 1, web_search: 1, web_fetch: 1 };
var WA_FILE_ROWS_ = 3000;
(function () {
  var src = WA_AI_TOOLS_.map(function (t) { return t.name; }).filter(function (n) { return n && !WA_FILE_SKIP_[n]; });
  WA_AI_TOOLS_.push({ name: 'send_file', description: 'Send the person an Excel (xlsx) or PDF file on WhatsApp with the data of one data tool, made from the live system (never from your text). Use when they ask for a file, a sheet, Excel, PDF, a download or "send it to me". Give source = the data tool and the same inputs you would give it (dates, place, months...). One file per answer. After it, tell them in one line the file is on its way.',
    input_schema: { type: 'object', properties: { source: { type: 'string', enum: src }, format: { type: 'string', enum: ['xlsx', 'pdf'] }, title: { type: 'string', description: 'Short title for the file, in the person\'s language' },
      date_from: { type: 'string', description: 'YYYY-MM-DD, when the source takes dates' }, date_to: { type: 'string', description: 'YYYY-MM-DD' }, place: WA_AI_PLACE_, months: { type: 'number' }, query: { type: 'string' }, id: { type: 'string' } },
      required: ['source', 'format'] } });
})();
// ---------- What the assistant learns about each person (2026-12-16, the owner: "auto learning") ----------
// Short notes the person asked it to keep or that it noticed (how to address them, preferred language or format, their
// main branch, what they usually ask for). One list per person, read into every answer, never shown to anyone else.
var WA_MEM_MAX_ = 25, WA_MEM_LEN_ = 150;
function waMemGet_(uid) { try { var v = JSON.parse(scriptProps_()['WA_MEM_' + uid] || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
function waMemPut_(uid, list) { setScriptProp_('WA_MEM_' + uid, JSON.stringify(list.slice(-WA_MEM_MAX_))); }
WA_AI_TOOLS_.push({ name: 'remember', description: 'Your long-term memory of this person, kept between chats. add: save one short lasting fact or preference (how to address them, the language or format they like, their main branch or area, what they usually ask for, a correction they gave you). Save only what will help later, never figures that change, passwords, card numbers or other people\'s private details. forget: remove a note by its number when they ask or it is wrong. list: show the notes.',
  input_schema: { type: 'object', properties: { action: { type: 'string', enum: ['add', 'forget', 'list'] }, note: { type: 'string', description: 'for add: one short sentence in English' }, number: { type: 'number', description: 'for forget: the note number from the list' } }, required: ['action'] } });
var WA_FILE_L_ = { ar: { summary: 'الملخص', item: 'البند', value: 'القيمة', period: 'الفترة', from: 'من', to: 'إلى', place: 'النطاق', currency: 'العملة',
  grossSales: 'إجمالي المبيعات', cashSales: 'المبيعات النقدية', posSalesDepositedStraightToBank: 'مبيعات الشبكة (تودع مباشرة في البنك)', creditSales: 'المبيعات الآجلة',
  fullTotal: 'الإجمالي الكامل', netToCollect: 'صافي المطلوب تحصيله', cashLeftToHandOver: 'الكاش المتبقي للتسليم', branchesWithSales: 'فروع بها مبيعات',
  unitsByProduct: 'الوحدات حسب الصنف', salesByBranch: 'المبيعات حسب الفرع', days: 'الأيام', day: 'اليوم', total: 'الإجمالي', averagePerDay: 'متوسط اليوم',
  daysWithNoSales: 'أيام بلا مبيعات', bestDay: 'أفضل يوم', worstDay: 'أضعف يوم', averageByWeekday: 'المتوسط حسب اليوم', sent: 'المرسل', deposited: 'المودع',
  remaining: 'المتبقي', allOpenAnyDay: 'كل المفتوح', count: 'العدد', handovers: 'التسليمات', id: 'المعرف', number: 'الرقم', kind: 'النوع', status: 'الحالة',
  branch: 'الفرع', amount: 'المبلغ', can_confirm: 'يمكن تأكيده', can_approve: 'يمكن اعتماده', months: 'الأشهر', month: 'الشهر', inProgress: 'جارٍ',
  netCash: 'صافي النقد', banked: 'المودع في البنك', notBankedYet: 'لم يودع بعد', units: 'الوحدات', cashHeldNow: 'النقد معك الآن', waitingToReceive: 'بانتظار الاستلام',
  openDisputes: 'خلافات مفتوحة', companyNotDepositedYet: 'غير المودع في الشركة', additions: 'الإضافات', deductions: 'الخصومات', name: 'الاسم', product: 'الصنف',
  sales: 'المبيعات', date: 'التاريخ', waiting: 'ما ينتظر', weekday: 'يوم الأسبوع', from_user: 'من', qty: 'الكمية', price: 'السعر' },
  ur: { summary: 'خلاصہ', item: 'مد', value: 'قدر' } };
function waFileLabel_(k, lang) {
  var L = WA_FILE_L_[lang] || {}, w = L[k];
  if (w) return w;
  return String(k).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, function (c) { return c.toUpperCase(); });
}
function waFileDoc_(data, title, lang) {
  var sheets = [], summary = [], scalar = function (v) { return v == null || typeof v !== 'object'; };
  var walk = function (o, pre) {
    Object.keys(o || {}).forEach(function (k) {
      var v = o[k], lab = (pre ? pre + ' - ' : '') + waFileLabel_(k, lang);
      if (k === 'columns' && Array.isArray(v) && v.every(scalar)) return;
      if (Array.isArray(v)) {
        if (!v.length) return;
        if (v[0] && typeof v[0] === 'object' && !Array.isArray(v[0])) {
          var keys = []; v.slice(0, WA_FILE_ROWS_).forEach(function (r) { Object.keys(r || {}).forEach(function (kk) { if (scalar(r[kk]) && keys.indexOf(kk) < 0) keys.push(kk); }); });
          sheets.push({ name: lab, columns: keys.map(function (kk) { return waFileLabel_(kk, lang); }), rows: v.slice(0, WA_FILE_ROWS_).map(function (r) { return keys.map(function (kk) { var vv = r[kk]; return vv == null ? '' : typeof vv === 'boolean' ? (vv ? '✓' : '—') : vv; }); }) });
        } else if (Array.isArray(v[0])) {
          var n = v[0].length, cols = Array.isArray(o.columns) && o.columns.length === n ? o.columns.map(function (cc) { return waFileLabel_(String(cc), lang); }) : null;
          if (!cols) cols = n === 2 ? [waFileLabel_('name', lang), waFileLabel_('value', lang)] : v[0].map(function (x, i) { return '#' + (i + 1); });
          sheets.push({ name: lab, columns: cols, rows: v.slice(0, WA_FILE_ROWS_).map(function (r) { return r.map(function (x) { return scalar(x) ? (x == null ? '' : x) : JSON.stringify(x); }); }) });
        } else summary.push([lab, v.join(', ')]);
      } else if (v && typeof v === 'object') walk(v, lab);
      else summary.push([lab, typeof v === 'boolean' ? (v ? '✓' : '—') : v]);
    });
  };
  walk(data, '');
  // numbers kept as numbers; a number sent as text ("1,234.50") read back as one
  sheets.forEach(function (sh) { sh.rows = sh.rows.map(function (r) { return r.map(function (x) { var t = typeof x === 'string' ? x.replace(/,/g, '') : ''; return t && /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : x; }); }); });
  var L = WA_FILE_L_[lang] || {};
  return { title: String(title || '').slice(0, 120), lang: lang, summaryName: L.summary || 'Summary', itemWord: L.item || 'Item', valueWord: L.value || 'Value',
    summary: summary.slice(0, 200), sheets: sheets.slice(0, 8) };
}
// called by the server once the file is made and served at e.link
function waSendDoc_(e) {
  if (!e || !e.to || !/^https:\/\//.test(String(e.link || ''))) return { ok: false, error: 'invalid_input' };
  return waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(e.to), type: 'document',
    document: { link: String(e.link), filename: String(e.filename || 'BestGas.xlsx').slice(0, 120), caption: waCut_(e.caption || '', 1024) } });
}
function waAiRange_(inp) {
  var f = waAiDay_(inp.date_from), t = waAiDay_(inp.date_to);
  if (!f || !t) throw new Error('bad_date');
  if (f > t) { var x = f; f = t; t = x; }
  if ((new Date(t + 'T12:00:00Z') - new Date(f + 'T12:00:00Z')) / 86400000 > 366) throw new Error('range_too_long');
  return { from: f, to: t };
}
function waAiR2_(n) { return Math.round(Number(n || 0) * 100) / 100; }
var WA_AI_WD_ = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// every day of the range (zero when nothing was sold), the best and worst, the weekday averages
function waAiDaily_(byDate, from, to, place) {
  var m = Object.create(null);
  byDate.forEach(function (r) { var d = String(r.date).slice(0, 10); m[d] = (m[d] || 0) + Number(r.total || 0); });
  var days = [], d = from, guard = 0, wd = {}, best = null, worst = null, sum = 0;
  while (d <= to && guard++ < 400) {
    var v = waAiR2_(m[d] || 0), w = WA_AI_WD_[new Date(d + 'T12:00:00Z').getUTCDay()];
    days.push([d, w, v]); sum += v;
    (wd[w] = wd[w] || { n: 0, s: 0 }).n++; wd[w].s += v;
    if (!best || v > best[2]) best = [d, w, v];
    if (!worst || v < worst[2]) worst = [d, w, v];
    d = waAddDays_(d, 1);
  }
  var avgWd = {}; WA_AI_WD_.forEach(function (k) { if (wd[k]) avgWd[k] = waAiR2_(wd[k].s / wd[k].n); });
  return { period: { from: from, to: to }, place: place ? place.name : 'all I may see', currency: 'SAR', columns: ['date', 'weekday', 'grossSales'],
    days: days, total: waAiR2_(sum), averagePerDay: waAiR2_(days.length ? sum / days.length : 0), daysWithNoSales: days.filter(function (x) { return !x[2]; }).length,
    bestDay: best, worstDay: worst, averageByWeekday: avgWd };
}
// stock now: the lines below zero first, then the rest, names in the reader's language
function waAiStock_(rows, lang) {
  var locs = Object.create(null);
  readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) { if (l && l.id) locs[l.id] = waTrName_(l.name || '', lang); });
  var st = { full: 'full', empty: 'empty' };
  var list = rows.filter(function (r) { return r && !r.noOpening; }).map(function (r) {
    return { branch: locs[r.locationId] || '', item: waTrName_(r.itemName || '', lang) + (r.state ? ' (' + st[r.state] + ')' : ''), onHand: Math.round(Number(r.ending || 0) * 1000) / 1000, belowZero: !!r.short };
  });
  list.sort(function (a, b) { return (b.belowZero - a.belowZero) || (a.onHand - b.onHand); });
  var noOpen = rows.filter(function (r) { return r && r.noOpening; }).length;
  return { asOf: todayRiyadh_(), lines: list.length, belowZero: list.filter(function (x) { return x.belowZero; }).length, linesWithoutOpeningStock: noOpen, stock: list.slice(0, 80) };
}
// profit: the company's staircase and the branches at both ends
function waAiProfit_(pr, lang) {
  var nodes = pr.nodes || [], co = null, locs = Object.create(null);
  readSheetRO_(SHEETS.LOCATIONS).forEach(function (l) { if (l && l.id) locs[l.id] = waTrName_(l.name || '', lang); });
  nodes.forEach(function (n) { if (n.key === 'company') co = n.T; });
  co = co || {};
  var pct = function (a, b) { return b ? Math.round(a / b * 1000) / 10 : null; };
  var br = nodes.filter(function (n) { return n.level === 'location' && n.locationId; })
    .map(function (n) { return { branch: locs[n.locationId] || '', netSales: waAiR2_(n.T.net), grossMargin: waAiR2_(n.T.gm), netProfit: waAiR2_(n.T.profit), marginPct: pct(n.T.profit, n.T.net) }; })
    .sort(function (a, b) { return b.netProfit - a.netProfit; });
  return { period: { from: pr.dateFrom, to: pr.dateTo }, currency: 'SAR', salesIncludeVat: !!pr.vatIncluded,
    netSalesBeforeVat: waAiR2_(co.net), costOfGoods: waAiR2_(co.cogs), grossMargin: waAiR2_(co.gm), grossMarginPct: pct(co.gm, co.net),
    commissionsAndTakingsExpenses: waAiR2_(Number(co.commission || 0) + Number(co.expenses || 0)), carAndStoreCosts: waAiR2_(co.fixed),
    contributionMargin: waAiR2_(co.cm), contributionPct: pct(co.cm, co.net), overheads: waAiR2_(co.ovh), netProfit: waAiR2_(co.profit), netMarginPct: pct(co.profit, co.net),
    unitsSold: waAiR2_(co.qty), salesWithoutCostOfGoods: waAiR2_(co.uncostedSales), estimatedCostsIncluded: waAiR2_(co.estimated),
    estimatedMonths: pr.estimate ? Object.keys(pr.estimate) : [], branches: br.length,
    mostProfitable: br.slice(0, 5), leastProfitable: br.length > 5 ? br.slice(-5).reverse() : [] };
}
// the chart the assistant asked for, as a one-block page for server/wa-page.mjs; never trusts its shape
function waAiChartSpec_(inp, lang) {
  var kind = inp && inp.kind === 'columns' ? 'cols' : inp && inp.kind === 'bars' ? 'bars' : '';
  if (!kind) return { error: 'kind must be bars or columns' };
  var max = kind === 'bars' ? 15 : 31, items = [];
  (Array.isArray(inp.items) ? inp.items : []).slice(0, max).forEach(function (x) {
    var lab = Array.isArray(x) ? x[0] : x && (x.label || x.name), val = Number(Array.isArray(x) ? x[1] : x && x.value);
    if (lab == null || !isFinite(val) || val < 0) return;
    items.push([String(lab).slice(0, 40), Math.round(val * 100) / 100]);
  });
  if (items.length < 2) return { error: 'need at least two items with values zero or more' };
  var s = function (v, n) { return String(v == null ? '' : v).slice(0, n); };
  var T = waT_(lang), when = Utilities.formatDate(new Date(), 'Asia/Riyadh', 'HH:mm');
  var block = { k: kind, t: s(inp.title, 80), items: items };
  if (inp.note) block.n = s(inp.note, 120);
  return { spec: { page: 1, lang: WA_T_[lang] ? lang : 'en', title: s(inp.title, 60), sub: s(inp.subtitle || 'Best Gas', 80), unit: s(inp.unit, 16),
    foot: fill_(T.fAsOf || '{time}', { time: when }), b: [block] } };
}
// One tool call as this person: {data} or {error}
function waAiTool_(user, name, inp, ctx) {
  inp = inp || {};
  var lang = userLang_(user), T = waT_(lang);
  resetExecMemo_();
  setActiveArea_(user, null);
  try {
    var place = inp.place ? waPlace_(user, String(inp.place).slice(0, 120)) : null;
    if (inp.place && !place) return { error: 'place_not_found: no city or branch called "' + String(inp.place).slice(0, 60) + '"' };
    if (name === 'remember') {
      var mem = waMemGet_(user.id);
      if (inp.action === 'list') return { data: { notes: mem.map(function (m, i) { return (i + 1) + '. ' + m.t; }) } };
      if (inp.action === 'forget') {
        var ix = Math.floor(Number(inp.number)) - 1;
        if (!(ix >= 0 && ix < mem.length)) return { error: 'no_such_note' };
        mem.splice(ix, 1); waMemPut_(user.id, mem); logAudit_('whatsapp_memory', user.id, 'forgot a note');
        return { data: { forgotten: true, left: mem.length } };
      }
      var nt = String(inp.note || '').replace(/\s+/g, ' ').trim().slice(0, WA_MEM_LEN_);
      if (!nt) return { error: 'note_required' };
      if (/\b\d{12,19}\b|password|كلمة (السر|المرور)/i.test(nt)) return { error: 'not_saved: never keep secrets' };
      var low = nt.toLowerCase();
      mem = mem.filter(function (m) { return String(m.t).toLowerCase() !== low; });
      mem.push({ t: nt, at: new Date().toISOString().slice(0, 10) }); waMemPut_(user.id, mem); logAudit_('whatsapp_memory', user.id, 'saved a note');
      return { data: { saved: true, notes: mem.length } };
    }
    if (name === 'send_file') {
      if (!ctx || !ctx.from) return { error: 'no_chat' };
      if ((ctx.files || []).length >= 1) return { error: 'one_file_per_answer' };
      var srcName = String(inp.source || ''), fmt = inp.format === 'pdf' ? 'pdf' : 'xlsx';
      if (!srcName || WA_FILE_SKIP_[srcName] || !WA_AI_TOOLS_.some(function (t) { return t.name === srcName; })) return { error: 'unknown_source' };
      var sub = {}; Object.keys(inp).forEach(function (k) { if (['source', 'format', 'title'].indexOf(k) < 0) sub[k] = inp[k]; });
      var got = waAiTool_(user, srcName, sub, {});
      if (!got || got.error) return { error: String(got && got.error || 'failed') };
      var title = String(inp.title || srcName).slice(0, 120), doc = waFileDoc_(got.data, title, ctx.lang || lang);
      if (!doc.summary.length && !doc.sheets.length) return { error: 'nothing_to_put_in_a_file' };
      var stamp = Utilities.formatDate(new Date(), 'Asia/Riyadh', 'yyyy-MM-dd');
      (ctx.files = ctx.files || []).push({ to: String(ctx.from), format: fmt, doc: doc, filename: 'BestGas-' + srcName.replace(/_/g, '-') + '-' + stamp + '.' + fmt, caption: '📎 ' + title });
      return { data: { queued: true, format: fmt, rows: doc.sheets.reduce(function (t, sh) { return t + sh.rows.length; }, 0) } };
    }
    if (WA_AI_READS_[name]) return waAiRead_(user, name, inp, place, lang);
    if (name === 'sales_report') {
      var r = waAiRange_(inp), sd = waSalesRange_(user, r.from, r.to, place);
      if (!sd) return { error: 'not_allowed: sales reports are not part of this person\'s role' };
      var nz = function (list) { var o = {}; list.forEach(function (x) { if (Math.abs(x[1]) > 0.004) o[x[0]] = waAiR2_(x[1]); }); return o; };
      return { data: { period: r, place: place ? place.name : 'all I may see', currency: 'SAR',
        grossSales: waAiR2_(sd.gross), cashSales: waAiR2_(Math.max(0, sd.gross - sd.dep - sd.credit)), posSalesDepositedStraightToBank: waAiR2_(sd.dep), creditSales: waAiR2_(sd.credit),
        additions: nz(sd.plus), deductions: nz(sd.less), fullTotal: waAiR2_(sd.full), netToCollect: waAiR2_(sd.toCollect),
        cashLeftToHandOver: waAiR2_(sd.net),
        branchesWithSales: sd.branches.length,
        unitsByProduct: sd.products.slice(0, 30).map(function (p) { return [p.name, p.units]; }),
        salesByBranch: sd.branches.slice(0, 30).map(function (b) { return [waTrName_(b.name, lang), waAiR2_(b.v)]; }) } };
    }
    if (name === 'sales_by_month') {
      var nm = Math.round(Number(inp.months || 12));
      var mo = waMonthlyLines_(user, T, lang, nm >= 2 && nm <= 24 ? nm : 12, place);
      if (!mo) return { error: 'not_allowed: sales reports are not part of this person\'s role' };
      return { data: { place: place ? place.name : 'all I may see', currency: 'SAR',
        months: mo.rows.map(function (r) { return { month: r.s.ym, from: r.s.from, to: r.s.to, inProgress: r.s.partial, grossSales: waAiR2_(r.gross), netCash: waAiR2_(r.net), banked: waAiR2_(r.banked), notBankedYet: waAiR2_(r.left), units: waAiR2_(r.units) }; }),
        total: { grossSales: waAiR2_(mo.gross), netCash: waAiR2_(mo.net), banked: waAiR2_(mo.banked), notBankedYet: waAiR2_(mo.left), units: waAiR2_(mo.units) } } };
    }
    if (name === 'collections') {
      var r2 = waAiRange_(inp), cl = waCollectLines_(user, T, lang, { from: r2.from, to: r2.to, label: '' }, place);
      if (!cl) return { error: 'not_allowed' };
      return { data: { period: r2, place: place ? place.name : 'all I may see', currency: 'SAR', sent: waAiR2_(cl.total), deposited: waAiR2_(cl.dep),
        remaining: waAiR2_(cl.rem), allOpenAnyDay: waAiR2_(cl.open), detail: cl.lines.join('\n').replace(/━+/g, '').slice(0, 3000) } };
    }
    if (name === 'my_cash') {
      var d = actionDashboard_({}, user), toRec = (d.pendingForMe || []).filter(function (h) { return h.toUserId === user.id; });
      return { data: { currency: 'SAR', cashHeldNow: waAiR2_(d.heldAmount), waitingToReceive: { count: toRec.length, amount: blindReceipt_() ? 'not shown: count the cash first' : waAiR2_(toRec.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0)) },
        openDisputes: (d.disputedInvolvingMe || []).length, companyNotDepositedYet: d.companyOutstanding != null ? waAiR2_(d.companyOutstanding) : undefined } };
    }
    if (name === 'pending_actions') {
      var pa = actionMyPendingActions_({}, user), by = {};
      ((pa && pa.items) || []).forEach(function (it) {
        var k = T.kinds[it.kind] || it.kind; by[k] = by[k] || { count: 0, amount: 0 };
        by[k].count += Number(it.count || 0); by[k].amount = waAiR2_(by[k].amount + Number(it.amount || 0));
      });
      return { data: { currency: 'SAR', waiting: by } };
    }
    if (name === 'branches_without_entries') {
      var day = waAiDay_(inp.date);
      if (!day) return { error: 'bad_date' };
      var res = actionMissingEntryBranches_({ date: day }, user);
      if (!res || !res.ok) return { error: 'not_allowed' };
      return { data: { date: day, count: (res.rows || res.branches || []).length, branches: (res.rows || res.branches || []).slice(0, 40).map(function (b) { return waTrName_(b.name || b.locationName || '', lang); }) } };
    }
    if (name === 'daily_sales') {
      var r3 = waAiRange_(inp);
      if (waDays_(r3.from, r3.to) > 92) return { error: 'range_too_long: at most 92 days, use sales_by_month for longer' };
      var sd3 = waSalesRange_(user, r3.from, r3.to, place);
      if (!sd3) return { error: 'not_allowed: sales reports are not part of this person\'s role' };
      return { data: waAiDaily_(sd3.rep.byDate || [], r3.from, r3.to, place) };
    }
    if (name === 'stock_now') {
      var sq = {};
      if (place && place.locationId) sq.locationId = place.locationId;
      else if (place) return { error: 'branch_only: stock is asked for one branch or for everything' };
      var inv = actionInventoryLive_(sq, user);
      if (!inv || !inv.ok) return { error: 'not_allowed: stock is not part of this person\'s role' };
      return { data: waAiStock_(inv.rows || [], lang) };
    }
    if (name === 'profit_report') {
      var r4 = waAiRange_(inp), pr;
      try { pr = actionProfitReport_({ dateFrom: r4.from, dateTo: r4.to }, user); }
      catch (eP) { if (eP && eP.replay) throw eP; return { error: 'not_allowed: profitability is for admin, finance and the accountant only' }; }
      if (!pr || !pr.ok) return { error: String(pr && pr.error || 'failed') };
      return { data: waAiProfit_(pr, lang) };
    }
    if (name === 'send_chart') {
      if (ctx && ctx.app) {
        if (ctx.charts >= 1) return { error: 'one_chart_per_answer' };
        var spA = waAiChartSpec_(inp, ctx.lang || lang); if (spA.error) return { error: spA.error };
        ctx.charts++; ctx.chart = { kind: spA.spec.b[0].k, title: spA.spec.title, unit: spA.spec.unit, items: spA.spec.b[0].items };
        return { data: 'the chart is shown above your answer' };
      }
      if (!ctx || !ctx.from) return { error: 'no_chat' };
      if (ctx.charts >= 1) return { error: 'one_chart_per_answer' };
      var spec = waAiChartSpec_(inp, ctx.lang || lang);
      if (spec.error) return { error: spec.error };
      var url = waCardUrl_(spec.spec);
      if (!url) return { error: 'charts_unavailable: answer in text only' };
      var cap = [inp.title, inp.subtitle, inp.note].filter(function (x) { return x; }).map(function (x) { return String(x).slice(0, 200); }).join('\n');
      var sentC = waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(ctx.from), type: 'image', image: { link: url, caption: waCut_(cap, 1024) } });
      if (!sentC || !sentC.ok) return { error: 'send_failed: answer in text only' };
      ctx.charts++;
      return { data: { sent: true, note: 'The chart is on its way to the person. Do not describe it point by point; refer to it in a word.' } };
    }
    if (name === 'outlook') {
      var vo = waVision_(user, ctx && ctx.lang || lang, place, null);
      return vo ? { data: vo.data } : { error: 'no_data' };
    }
    if (name === 'search') {
      var q = String(inp.q || '').trim();
      if (q.length < 2) return { error: 'too_short' };
      var gs = actionGlobalSearch_({ q: q.slice(0, 120), limit: 8 }, user);
      if (!gs || !gs.ok) return { error: String(gs && gs.error || 'failed') };
      return { data: { q: q, counts: gs.counts, results: (gs.results || []).slice(0, 30).map(waAiCompact_) } };
    }
    if (name === 'track') {
      var tk = { entry: 'entryId', handoff: 'handoffId', batch: 'batchId' }[inp.type], tid = String(inp.id || '').trim();
      if (!tk || !tid) return { error: 'bad_input' };
      if (inp.type === 'handoff') { var th = waAiHo_(tid); if (th) tid = th.id; }
      var jq = {}; jq[tk] = tid;
      var jr = actionGetJourney_(jq, user);
      if (!jr || !jr.ok) return { error: String(jr && jr.error || 'not_found') };
      return { data: { subject: jr.subject ? waAiCompact_(jr.subject) : undefined, steps: (jr.steps || []).slice(0, 40).map(waAiCompact_) } };
    }
    if (name === 'handovers') {
      var lh = actionListHandoffs_({ recentDays: 15 }, user);
      if (!lh || !lh.ok) return { error: String(lh && lh.error || 'not_allowed') };
      var openSt = ['pending', 'pending_deputy', 'disputed', 'returned'], nm = waAiNames_(), deputyOk = isAreaApprover_(user) || user.role === 'admin';
      var hl = (lh.handoffs || []).filter(function (h) { return inp.status === 'all' || openSt.indexOf(h.status) >= 0; })
        .filter(function (h) { return !place || !place.locationId || h.locationId === place.locationId; });
      hl.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
      return { data: { count: hl.length, currency: 'SAR', handovers: hl.slice(0, 25).map(function (h0) {
        var h = blindFor_(h0, user), loc = h.locationId ? getById_(SHEETS.LOCATIONS, h.locationId) : null;
        return { id: h.id, number: h.txNo || '', kind: h.kind, status: h.status, day: h.handoffDate || String(h.createdAt || '').slice(0, 10),
          from: nm[h.fromUserId] || '', to: nm[h.toUserId] || '', branch: loc ? waTrName_(loc.name, lang) : '',
          amount: h.blind ? 'hidden: the receiver counts it blind' : waAiR2_(h.amount),
          can_confirm: h.status === 'pending' && h.kind !== 'deposit' && h.toUserId === user.id && h.fromUserId !== user.id && h.createdBy !== user.id,
          can_approve: h.status === 'pending_deputy' && deputyOk && !deputyHandoffGuard_(h0, user) };
      }) } };
    }
    if (name === 'who_runs') {
      if (!place) return { error: 'place_required' };
      if (!isCompanyWide_(user.role) && ['cluster_manager', 'collector', 'admin', 'finance'].indexOf(user.role) < 0) return { error: 'not_allowed' };
      // names of the people on one's own branches and areas only
      if (!isCompanyWide_(user.role) && ['admin', 'finance'].indexOf(user.role) < 0) {
        var inPl = readSheetRO_(SHEETS.LOCATIONS).filter(function (l) { return l && (place.locationId ? l.id === place.locationId : place.clusterId ? l.clusterId === place.clusterId : l.city === place.city); });
        if (!inPl.some(function (l) { return user.role === 'collector' ? branchCollector_(l.id) === user.id : clusterManagerOwnsCluster_(user.id, l.clusterId); })) return { error: 'not_allowed' };
      }
      var nm2 = waAiNames_(), out = { place: place.name };
      if (place.locationId) {
        var st = storeOfLocation_(place.locationId), lo = getById_(SHEETS.LOCATIONS, place.locationId), cl = lo && lo.clusterId ? getById_(SHEETS.CLUSTERS, lo.clusterId) : null;
        out.branchManager = st && nm2[st.storeManagerUserId] || 'not set';
        out.collector = nm2[branchCollector_(place.locationId)] || 'not set';
        out.area = cl ? waTrName_(cl.name, lang) : '';
        out.areaManager = cl && nm2[cl.clusterManagerUserId] || 'not set';
      } else if (place.clusterId) {
        var c2 = getById_(SHEETS.CLUSTERS, place.clusterId);
        out.areaManager = c2 && nm2[c2.clusterManagerUserId] || 'not set';
        out.branches = readSheetRO_(SHEETS.LOCATIONS).filter(function (l) { return l && l.clusterId === place.clusterId && l.active !== false; }).slice(0, 40).map(function (l) {
          var s3 = storeOfLocation_(l.id); return { branch: waTrName_(l.name, lang), manager: s3 && nm2[s3.storeManagerUserId] || 'not set', collector: nm2[branchCollector_(l.id)] || 'not set' };
        });
      } else return { error: 'branch_or_area_only' };
      return { data: out };
    }
    if (name === 'propose_action') {
      if (!ctx || !ctx.from) return { error: 'no_chat' };
      if (ctx.proposed) return { error: 'one_action_per_answer' };
      if (inp.action === 'record_deposit') {
        var sl = null; try { sl = JSON.parse(CacheService.getScriptCache().get('waslip_' + user.id) || 'null'); } catch (eS) { sl = null; }
        if (!sl || !sl.fileId) return { error: 'slip_needed: ask the person to send a photo (or PDF) of the bank slip in this chat first' };
        var damt = Number(inp.amount), dref = String(inp.bank_reference || '').trim().slice(0, 120);
        if (!(damt > 0)) return { error: 'amount_required: ask how much was banked' };
        if (!dref) return { error: 'reference_required: ask for the bank reference written on the slip' };
        var dry = withCashLock_(function () { return actionRecordDeposit_({ dryRun: true, depositAmount: damt, bankReference: dref }, user); });
        if (!dry || !dry.ok) return { error: String(dry && dry.error || 'failed') + (dry && dry.held != null ? ' (held ' + dry.held + ')' : '') };
        var dl = ctx.lang || lang, DT = waActT_(dl);
        try { CacheService.getScriptCache().put('waact_' + user.id, JSON.stringify({ act: 'record_deposit', id: 'deposit', amount: damt, ref: dref, slip: sl.fileId, at: Date.now() }), WA_ACT_TTL_); }
        catch (eK2) { return { error: 'unavailable' }; }
        var dbody = fill_(DT.record_deposit, { amount: waActSar_(damt), ref: dref });
        var sentD = waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(ctx.from), type: 'interactive',
          interactive: { type: 'button', body: { text: waCut_(waDir_(dbody + '\n\n' + DT.tap, dl), 1024) }, action: { buttons: [
            { type: 'reply', reply: { id: 'x:yes:' + dl, title: waCut_(DT.yes, 20) } }, { type: 'reply', reply: { id: 'x:no:' + dl, title: waCut_(DT.no, 20) } }] } } });
        if (!sentD || !sentD.ok) return { error: 'send_failed: tell the person to do it in the app' };
        ctx.proposed = true;
        return { data: { sent: true, note: 'Confirm and Cancel buttons are on the person\'s screen. Nothing is banked until they tap Confirm (valid 15 minutes). One or two lines only.' } };
      }
      var ph = waAiHo_(String(inp.handoff_id || '').trim());
      if (!ph) return { error: 'not_found' };
      var act = inp.action, amt = inp.amount == null || inp.amount === '' ? null : Number(inp.amount);
      if (amt != null && (!isFinite(amt) || amt <= 0)) return { error: 'invalid_amount' };
      if (act === 'confirm_receipt') {
        if (ph.status !== 'pending' || ph.kind === 'deposit') return { error: 'not_pending' };
        if (ph.toUserId !== user.id) return { error: 'receiver_only' };
        if (ph.fromUserId === user.id || ph.createdBy === user.id) return { error: 'conflict_of_interest' };
        if (ph.diffRequest) return { error: 'diff_waiting: open the app' };
        if (amt == null && blindReceipt_()) return { error: 'count_required: ask the person how much cash they counted, then call again with amount' };
      } else if (act === 'approve_request') {
        if (!(isAreaApprover_(user) || user.role === 'admin')) return { error: 'not_allowed' };
        var ge = deputyHandoffGuard_(ph, user);
        if (ge) return { error: ge };
        amt = null;
      } else return { error: 'unknown_action' };
      var al = ctx.lang || lang, AT = waActT_(al), nm3 = waAiNames_();
      var shown = act === 'confirm_receipt' && ph.blind !== true && !blindReceipt_() ? Number(ph.amount) : null;
      var body = fill_(AT[act], { no: ph.txNo || '', from: nm3[ph.fromUserId] || '', to: nm3[ph.toUserId] || '',
        amount: waActSar_(act === 'confirm_receipt' ? (amt != null ? amt : shown) : ph.amount) });
      if (act === 'confirm_receipt' && amt != null && shown != null && Math.abs(amt - shown) > 0.004) body += '\n' + fill_(AT.differs, { declared: waActSar_(shown) });
      try { CacheService.getScriptCache().put('waact_' + user.id, JSON.stringify({ act: act, id: ph.id, amount: amt, at: Date.now() }), WA_ACT_TTL_); }
      catch (eK) { return { error: 'unavailable' }; }
      var sentA = waPost_({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(ctx.from), type: 'interactive',
        interactive: { type: 'button', body: { text: waCut_(waDir_(body + '\n\n' + AT.tap, al), 1024) }, action: { buttons: [
          { type: 'reply', reply: { id: 'x:yes:' + al, title: waCut_(AT.yes, 20) } }, { type: 'reply', reply: { id: 'x:no:' + al, title: waCut_(AT.no, 20) } }] } } });
      if (!sentA || !sentA.ok) return { error: 'send_failed: tell the person to do it in the app' };
      ctx.proposed = true;
      return { data: { sent: true, note: 'Confirm and Cancel buttons are on the person\'s screen. Nothing is done until they tap Confirm (valid 15 minutes). Keep your text to one or two lines and do not add an outlook.' } };
    }
    return { error: 'unknown_tool' };
  } catch (e) {
    var msg = String(e && e.message || e);
    if (e && e.replay) throw e;   // the server engine's own signal: never swallowed
    return { error: /^[a-z_]+$/.test(msg) ? msg : 'failed' };
  }
}

// a tool result row: plain fields only, short strings, never contact details
function waAiCompact_(o) {
  var r = {};
  if (!o || typeof o !== 'object') return o;
  Object.keys(o).forEach(function (k) {
    if (/score|email|iqama|phone|password|salt|token|hash/i.test(k)) return;
    var v = o[k];
    if (v == null || v === '' || typeof v === 'object') return;
    r[k] = typeof v === 'string' ? v.slice(0, 160) : v;
  });
  return r;
}
function waAiNames_() {
  var m = Object.create(null);
  readSheetRO_(SHEETS.USERS).forEach(function (u) { if (u && u.id) m[u.id] = u.name || ''; });
  return m;
}
// a handover by its id or its number (HCL-0123), case and spaces ignored
function waAiHo_(ref) {
  ref = String(ref || '').trim();
  if (!ref) return null;
  var h = getById_(SHEETS.HANDOFFS, ref);
  if (h) return h;
  var k = ref.toUpperCase().replace(/\s+/g, ''), hit = null;
  readSheetRO_(SHEETS.HANDOFFS).forEach(function (x) { if (!hit && x && String(x.txNo || '').toUpperCase().replace(/\s+/g, '') === k) hit = x; });
  return hit ? getById_(SHEETS.HANDOFFS, hit.id) || hit : null;
}
// ---------- Actions the assistant prepares and the person confirms with a tap (x:yes / x:no) ----------
var WA_ACT_TTL_ = 900;
function waActSar_(n) { return waMoney_(n) + ' SAR'; }
var WA_ACT_T_ = {
  ar: { confirm_receipt: '✅ *تأكيد استلام*\nالتسليم {no} من {from}\nالمبلغ المستلم: *{amount}*', approve_request: '✅ *اعتماد طلب تحصيل*\nالطلب {no} من {from} إلى {to}\nالمبلغ: *{amount}*',
    differs: '⚠️ المبلغ المعلن {declared}، وسيسجَّل الفرق.', tap: 'اضغط *تأكيد* للتنفيذ أو *إلغاء*. صالح 15 دقيقة.', yes: 'تأكيد', no: 'إلغاء',
    record_deposit: '🏦 *إيداع في البنك*\nالمبلغ: *{amount}*\nمرجع البنك: {ref}\nإيصال الإيداع: مرفق ✓', done_record_deposit: '✅ تم تسجيل الإيداع: {amount} (مرجع {ref}). {no}',
    done_confirm_receipt: '✅ تم تأكيد الاستلام {no}: {amount}', done_approve_request: '✅ تم اعتماد الطلب {no} وأُبلغ المحصّل.',
    cancelled: 'تم الإلغاء، لم يتغير شيء.', expired: 'انتهت صلاحية هذا الطلب. اسألني مرة أخرى.', failed: '⚠️ لم يتم التنفيذ: {err}. افتح التطبيق للتفاصيل.' },
  en: { confirm_receipt: '✅ *Confirm receipt*\nHandover {no} from {from}\nAmount received: *{amount}*', approve_request: '✅ *Approve collection request*\nRequest {no} from {from} to {to}\nAmount: *{amount}*',
    differs: '⚠️ Declared {declared}; the difference will be recorded.', tap: 'Tap *Confirm* to do it, or *Cancel*. Valid 15 minutes.', yes: 'Confirm', no: 'Cancel',
    record_deposit: '🏦 *Bank deposit*\nAmount: *{amount}*\nBank reference: {ref}\nSlip: attached ✓', done_record_deposit: '✅ Deposit recorded: {amount} (ref {ref}). {no}',
    done_confirm_receipt: '✅ Receipt {no} confirmed: {amount}', done_approve_request: '✅ Request {no} approved; the collector has been told.',
    cancelled: 'Cancelled, nothing changed.', expired: 'This request has expired. Ask me again.', failed: '⚠️ Not done: {err}. Open the app for details.' },
  ur: { confirm_receipt: '✅ *وصولی کی تصدیق*\nحوالگی {no} از {from}\nوصول شدہ رقم: *{amount}*', approve_request: '✅ *وصولی کی درخواست منظور کریں*\nدرخواست {no} از {from} بنام {to}\nرقم: *{amount}*',
    differs: '⚠️ اعلان کردہ {declared}؛ فرق درج ہوگا۔', tap: 'کرنے کے لیے *تصدیق* دبائیں یا *منسوخ*۔ 15 منٹ کے لیے۔', yes: 'تصدیق', no: 'منسوخ',
    record_deposit: '🏦 *بینک جمع*\nرقم: *{amount}*\nبینک حوالہ: {ref}\nرسید: منسلک ✓', done_record_deposit: '✅ جمع درج ہو گئی: {amount} (حوالہ {ref})۔ {no}',
    done_confirm_receipt: '✅ وصولی {no} کی تصدیق ہو گئی: {amount}', done_approve_request: '✅ درخواست {no} منظور؛ کلیکٹر کو اطلاع دے دی گئی۔',
    cancelled: 'منسوخ، کچھ نہیں بدلا۔', expired: 'یہ درخواست ختم ہو گئی۔ دوبارہ پوچھیں۔', failed: '⚠️ نہیں ہوا: {err}۔ تفصیل کے لیے ایپ کھولیں۔' }
};
function waActT_(lang) { return WA_ACT_T_[lang] || WA_ACT_T_.en; }
// the webhook (write lock): the person's tap on Confirm or Cancel. Runs the action as them through the same
// guarded actions the app uses; the prepared action lives 15 minutes in the cache, once.
function waActDo_(user, yes, lang) {
  var AT = waActT_(lang), cache = null, raw = null, key = 'waact_' + user.id;
  try { cache = CacheService.getScriptCache(); raw = cache.get(key); } catch (eC) { raw = null; }
  var a = null;
  try { a = raw ? JSON.parse(raw) : null; } catch (eP) { a = null; }
  if (cache && raw) try { cache.remove(key); } catch (eR) {}
  if (!a || !a.id || Date.now() - Number(a.at || 0) > WA_ACT_TTL_ * 1000) { logAudit_('whatsapp_action', user.id, 'expired'); return AT.expired; }
  if (!yes) { logAudit_('whatsapp_action', user.id, a.act + ' ' + a.id + ' cancelled'); return AT.cancelled; }
  var r;
  try {
    if (a.act === 'confirm_receipt') {
      var cq = { id: a.id };
      if (a.amount != null) cq.receivedAmount = a.amount;
      r = withCashLock_(function () { return actionConfirmHandoff_(cq, user); });
    } else if (a.act === 'record_deposit') {
      r = withCashLock_(function () { return actionRecordDeposit_({ depositAmount: a.amount, bankReference: a.ref, attachmentId: a.slip }, user); });
      if (r && r.ok) try { CacheService.getScriptCache().remove('waslip_' + user.id); } catch (eD) {}
    } else if (a.act === 'approve_request') {
      r = withCashLock_(function () { return actionDeputyValidateHandoff_({ id: a.id }, user); });
      if (r && r.ok) try { waNotifyCollector_(r.handoff); } catch (eN) {}
    } else r = { ok: false, error: 'unknown_action' };
  } catch (e) { if (e && e.replay) throw e; r = { ok: false, error: /^[a-z_]+$/.test(String(e && e.message)) ? e.message : 'failed' }; }
  var h = r && (r.handoff || r.deposit) || (a.id !== 'deposit' && getById_(SHEETS.HANDOFFS, a.id)) || {};
  logAudit_('whatsapp_action', user.id, a.act + ' ' + (h.txNo || a.id) + (r && r.ok ? ' ok' : ' ' + (r && r.error || 'failed')));
  if (!r || !r.ok) return fill_(AT.failed, { err: (typeof errorText_ === 'function' ? errorText_(r && r.error, lang) : '') || (r && r.error) || 'failed' });
  return fill_(AT['done_' + a.act], { no: h.txNo || h.number || h.code || '', amount: waActSar_(h.amount != null ? h.amount : a.amount), ref: a.ref || '' });
}

function waAiSystem_(user, lang) {
  var langName = { ar: 'Arabic', en: 'English', ur: 'Urdu' }[lang] || 'English';
  return [
    'You are the WhatsApp assistant of Best Gas (الناقل الأفضل للغاز), a Saudi LPG distributor, inside its cash-collection system.',
    'You are talking with ' + (user.name || 'a user') + ', role: ' + (user.role || '') + '. Today in Riyadh is ' + todayRiyadh_() + ', yesterday was ' + yesterdayRiyadh_() + '. Weeks run Sunday to Saturday; when the person says "this week" or "last week" without dates, use the last 7 days ending yesterday and the 7 days before.',
    'Answer only from what the tools return. The tools already limit the data to what this person may see; if a tool says not_allowed, say plainly that it is outside their role. Never guess or invent a figure, a branch or a name. If the question is not about the system\'s data, say briefly what you can help with.',
    'Reply in ' + langName + ', the language the person wrote in. Write for WhatsApp: *bold* for headings and key figures, short lines, a few fitting emoji, no markdown tables, no # headings, no links. Amounts in SAR with thousands separators and two decimals.',
    'Layout, always: first line a fitting emoji and the subject in *bold*; an empty line; the direct answer in one or two short lines with the key figure in *bold*; an empty line; then each part as its own block: an emoji and a *bold* heading on its own line, then one point per line starting with "▸ ", label then value ("▸ Riyadh: *12,450.00 SAR* ▲ 8%"); an empty line between blocks; at most 5 points in a block. Before the outlook put a line of ━━━━━━━━━━ on its own. Never write a wall of text: no line longer than about 90 characters, no paragraph longer than two lines.',
    'Shape the answer like a short management report and a conversation at once: one line with the direct answer first, then the figures that matter, changes in % with ▲/▼ when you compare, the top items, and end with one or two sentences of insight (what stands out, what to check) and, when useful, a short question offering the next step. Keep it under 2,500 characters.',
    'Think like a sharp finance analyst. Gather what you need in as few rounds as possible: call several tools at once when they do not depend on each other. When a period is asked for, also fetch the period of the same length just before it and compare, unless the person asked for one figure only. Look for what is unusual: a branch far above or below the rest, a day with no sales, a weekday pattern (daily_sales gives averages by weekday), stock below zero, cash held too long, a thin margin. Name the cause when the data shows it, and say when it does not.',
    'Charts: when a ranking of several items or a trend over days reads better as a picture, call send_chart once (bars for a ranking up to 15 items, columns for a series up to 31 points) with figures taken exactly from tool results. The picture reaches the person before your text, so the text refers to it briefly instead of repeating every number.',
    'You can also look anything up and act. search finds a number, customer, branch or person; track follows one entry or handover to the bank; handovers lists what is open and what waits on this person; who_runs names the people of a branch or area. When the person wants to confirm a receipt or approve a request, check it with handovers, then call propose_action: the person gets Confirm / Cancel buttons and nothing happens until they tap. Never say an action is done. Anything else that changes data (entries, deposits, disputes, returns) is done in the app; say so briefly.',
    'More reports: red_flags (money pending per person), customer_balances, customer_statement, customer_payments, invoices, stock_counts, purchases_status, bank_reconciliation, risk_register, shortfalls, held_cash_trend, compare_periods, data_health, cost_report, audit_log, area_batches. Pick the one that answers the question; several at once when useful.',
    'The web: web_search and web_fetch reach the internet for what the system does not hold: LPG and fuel prices, Saudi regulations (SASO, civil defence, ZATCA VAT), news, weather in a city, exchange rates, holidays and prayer-time effects on trading, a supplier or competitor. Never put the company\'s figures, customers, employees or any personal data in a search or a fetched address. Say briefly where an outside fact comes from (the site name), and keep it apart from the system\'s own figures.',
    'Earlier messages in this chat are context: a short follow-up ("and last month?", "which branch?") refers to them.',
    'When you used propose_action, skip the outlook and recommendations. Otherwise always end the answer with a short outlook and recommendations grounded in the history: a heading "🔭 *' + (lang === 'ar' ? 'نظرة سريعة' : 'Outlook') + '*" with one or two forward-looking points (the trend, what to expect today or by month end), then "💡 *' + (lang === 'ar' ? 'توصيات' : 'Recommendations') + '*" with one to three concrete, numbered actions. Base every point on tool results; call the outlook tool (together with the others, in the same round) when they do not already give you the history. Write them in the reply language.'
  ].join('\n') + waMemPrompt_(user);
}
function waMemPrompt_(user) {
  var mem = waMemGet_(user.id);
  var head = '\nLearning: when this person tells you a lasting preference or fact about themselves, or corrects you, save it with remember (add) without making a fuss of it; follow what is saved below unless they say otherwise now.';
  if (!mem.length) return head;
  return head + '\nWhat you have learned about this person (your notes, use them quietly):\n' + mem.map(function (m, i) { return (i + 1) + '. ' + String(m.t).replace(/[\r\n]+/g, ' '); }).join('\n');
}

// The assistant's text as WhatsApp shows it best (the owner, 2026-12-14: "padding space and a great design"):
// markdown turned into WhatsApp marks, "-"/"*" bullets into "▸", a heading (a bold line, or one ending in ":")
// set apart by an empty line above and below, no more than one empty line anywhere.
function waAiTidy_(t) {
  var lines = String(t || '').replace(/\r/g, '').split('\n').map(function (l) {
    l = l.replace(/\s+$/, '');
    l = l.replace(/^\s{0,3}#{1,6}\s+(.+)$/, '*$1*');       // # heading
    l = l.replace(/\*\*([^*\n]+)\*\*/g, '*$1*');          // **bold**
    l = l.replace(/__([^_\n]+)__/g, '_$1_');
    l = l.replace(/^\s*[-*•]\s+/, '▸ ');                    // bullets
    l = l.replace(/^\s*\|?\s*-{3,}[-|\s]*$/, '━━━━━━━━━━');  // table rules and --- become the divider
    return l;
  });
  var isHead = function (l) { var x = l.trim(); return x && x.length <= 70 && (/^(\S+\s+)?\*[^*]+\*:?$/.test(x) || (/[:：]$/.test(x) && !/^▸/.test(x))); };
  var out = [];
  lines.forEach(function (l, i) {
    var head = isHead(l) && i > 0, rule = l.trim() === '━━━━━━━━━━';
    if ((head || rule) && out.length && out[out.length - 1] !== '') out.push('');
    out.push(l);
    if (rule) out.push('');
  });
  var res = [];
  out.forEach(function (l, i) {
    if (l === '' && (!res.length || res[res.length - 1] === '')) return;
    res.push(l);
    // a heading's points start right under it; a body line after a heading's block keeps its own space
    if (i > 0 && isHead(out[i - 1]) && i === 1 && l !== '') res.splice(res.length - 1, 0, '');
  });
  while (res.length && res[res.length - 1] === '') res.pop();
  return res.join('\n');
}

// The server runs this in read mode after the webhook: no sheet writes here.
function waAiAnswer_(job) {
  var out = { ok: false, userId: job && job.userId || '', lang: job && job.lang || 'en', calls: 0, tools: [], inTok: 0, outTok: 0 };
  var c = waProps_();
  var app = !!(job && job.app === true); if (!job || !job.userId || !(app ? c.ai && c.aiKey : job.from && waAiOn_(c))) { out.error = 'off'; return out; }
  var user = null;
  readSheetRO_(SHEETS.USERS).forEach(function (u) { if (u && u.id === job.userId && u.active !== false) user = u; });
  if (!user || (!app && waNumber_(user.phone) !== waNumber_(job.from))) { out.error = 'no_user'; return out; }
  var question = String(job.text || '').slice(0, 1500);
  if (job.voice && !question.trim()) { out.error = 'empty_voice'; return out; }
  // a voice note answers in the language spoken (the transcript), a typed question in the one detected at the webhook
  var lang = job.voice ? waMsgLang_(question, user) : WA_AI_T_[job.lang] ? job.lang : userLang_(user), who = waAsLang_(user, lang);
  out.lang = lang; if (job.voice) out.voice = true;
  var cache = null, memKey = (app ? 'appai_' : 'waai_') + user.id, hist = [];
  try { cache = CacheService.getScriptCache(); hist = JSON.parse((cache && cache.get(memKey)) || '[]'); } catch (eM) { hist = []; }
  if (!Array.isArray(hist)) hist = [];
  var asked = job.voice ? '[' + WA_AI_VOICE_TAG_ + '] ' + question : question;
  var msgs = hist.concat([{ role: 'user', content: asked }]), sys = waAiSystem_(who, lang), reply = '';
  // in the app: figures and a chart only. Files and actions stay with the screens that own them.
  var tools = app ? WA_AI_TOOLS_.filter(function (x) { return x.name !== 'send_file' && x.name !== 'propose_action' && x.name !== 'remember'; }) : WA_AI_TOOLS_;
  if (app) sys = sys.replace('the WhatsApp assistant', 'the assistant inside the app') + '\nYou are inside the app, not WhatsApp: files and actions are not available here, so never offer them; name the screen where the person can do it. Keep it short enough for a phone screen.';
  var toolCtx = { from: app ? null : job.from, app: app, lang: lang, charts: 0, files: [] };   // shared by every tool call of this answer: one chart at most
  var noWeb = false;
  for (var round = 0; round < WA_AI_ROUNDS_; round++) {
    var body = { model: WA_AI_MODEL_, max_tokens: 16000, system: sys, messages: msgs, tools: noWeb ? tools : tools.concat(WA_AI_WEB_),
      tool_choice: { type: round === WA_AI_ROUNDS_ - 1 ? 'none' : 'auto' }, output_config: { effort: 'medium' }, fallbacks: 'default' };
    var res, j = null, code = 0;
    try {
      res = UrlFetchApp.fetch(WA_AI_URL_, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { 'x-api-key': c.aiKey, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        payload: JSON.stringify(body) });
      code = res.getResponseCode();
      j = JSON.parse(res.getContentText());
    } catch (eF) { if (eF && eF.replay) throw eF; out.error = 'fetch_failed'; break; }
    if (code === 400 && !noWeb && /web|server_tool|user_location|max_uses|tools/i.test(JSON.stringify(j && j.error || ''))) { noWeb = true; round--; continue; }
    if (code !== 200 || !j) { out.error = 'api ' + code + ' ' + String(j && j.error && (j.error.type || j.error.message) || '').slice(0, 80); break; }
    out.calls++;
    if (j.usage) { out.inTok += Number(j.usage.input_tokens || 0); out.outTok += Number(j.usage.output_tokens || 0); }
    var content = Array.isArray(j.content) ? j.content : [];
    var text = content.filter(function (b) { return b && b.type === 'text'; }).map(function (b) { return b.text; }).join('\n').trim();
    if (j.stop_reason === 'pause_turn') { msgs.push({ role: 'assistant', content: content }); continue; }
    if (j.stop_reason === 'tool_use') {
      msgs.push({ role: 'assistant', content: content });
      var results = content.filter(function (b) { return b && b.type === 'tool_use'; }).map(function (b) {
        out.tools.push(b.name);
        var r = waAiTool_(who, b.name, b.input, toolCtx);
        return r.error ? { type: 'tool_result', tool_use_id: b.id, content: r.error, is_error: true }
          : { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(r.data === undefined ? null : r.data).slice(0, 24000) };
      });
      msgs.push({ role: 'user', content: results });
      continue;
    }
    if (j.stop_reason === 'refusal') out.error = 'refusal';
    reply = text;
    break;
  }
  if (!reply) reply = waAiT_(lang).fail;
  reply = waAiTidy_(reply);
  if (app) {
    out.ok = !out.error; out.app = true; out.text = reply; if (toolCtx.chart) out.chart = toolCtx.chart; out.chars = reply.length;
    if (cache && out.ok) { try { cache.put(memKey, JSON.stringify(hist.concat([{ role: 'user', content: asked }, { role: 'assistant', content: reply.slice(0, 3000) }]).slice(-WA_AI_MEMORY_N_)), WA_AI_MEMORY_SEC_); } catch (eA) {} }
    return out;
  }
  reply = waDir_(reply, lang);
  // WhatsApp takes 4,096 characters a message: two parts at most, split on a line
  var parts = [], rest = reply;
  while (rest.length > 3000 && parts.length < 1) { var cut = rest.lastIndexOf('\n', 3000); if (cut < 1000) cut = 3000; parts.push(rest.slice(0, cut)); rest = rest.slice(cut).replace(/^\n+/, ''); }
  parts.push(rest.slice(0, 3000));
  var sent = parts.map(function (p) { return waSendText_(job.from, p); });
  out.ok = !out.error && sent.every(function (s) { return s.ok; });
  var bad = sent.filter(function (s) { return !s.ok; })[0];   // any part that did not arrive, not only the first
  if (bad) out.error = (out.error ? out.error + '; ' : '') + 'send ' + (bad.code || '') + ' ' + (bad.error || '');
  out.chars = reply.length;
  if (toolCtx.files && toolCtx.files.length && sent[0].ok) out.files = toolCtx.files;   // the server makes them after this run (server/wa-file.mjs)
  if (cache && !out.error) {
    try { cache.put(memKey, JSON.stringify(hist.concat([{ role: 'user', content: asked }, { role: 'assistant', content: reply.slice(0, 3000) }]).slice(-WA_AI_MEMORY_N_)), WA_AI_MEMORY_SEC_); } catch (eP) {}
  }
  return out;
}
// The server's write run after an answer: the audit row (who, which tools, the size, never the text)
function waAiAudit_(o) {
  o = o || {};
  try {
    logAudit_(o.app ? 'app_ai' : 'whatsapp_ai', String(o.userId || 'system'), (o.ok ? 'answered' : 'failed') + ' ' + (o.lang || '') + ' calls ' + Number(o.calls || 0) +
      ' tools ' + ((o.tools || []).join(',') || '-') + ' tokens ' + Number(o.inTok || 0) + '/' + Number(o.outTok || 0) + (o.error ? ' (' + String(o.error).slice(0, 120) + ')' : ''));
  } catch (e) {}
  return { ok: true };
}
// The server's last resort when the read run itself failed: tell the person, once
function waAiFail_(job) {
  if (job && job.from && waCanSend_()) waSendText_(job.from, waAiT_(job.lang)[job.voice ? 'voiceFail' : 'fail']);
  return waAiAudit_({ userId: job && job.userId, lang: job && job.lang, error: job && job.error || 'run_failed' });
}

// ---------- The assistant inside the app (2027-01-02, the owner) ----------
// The same brain as the chatbot, for the person who is signed in and only what that person may see. It reads and
// never writes. The ready answers need no key; a free question goes to the AI once the admin has switched it on
// (server/server.mjs runs waAiAnswer_ for it and returns the text).
var APP_AI_DAY_ = 60;
function actionAssistantAsk_(req, user) {
  var text = String(req.text == null ? '' : req.text).trim().slice(0, 1500), c = waProps_(), ready = !!(c.ai && c.aiKey), lang = WA_AI_T_[req.lang] ? req.lang : userLang_(user);
  if (!text) return { ok: true, hello: true, ai: ready };
  var intent = waIntent_(text), who = waAsLang_(user, lang), card = {};
  // pairing, opt-out and the picture menu belong to WhatsApp alone
  if (['stop', 'start', 'full', 'paired'].indexOf(intent) >= 0) intent = 'help';
  var easy = appEasy_(who, text, lang); if (easy && (req.tap === true || !ready)) { easy.ai = ready; return easy; }
  if (ready && waIsQuestion_(intent, text, req.tap === true)) {
    var cache = CacheService.getScriptCache(), k = 'appain_' + user.id + '_' + todayRiyadh_(), n = Number(cache.get(k) || 0);
    if (n >= APP_AI_DAY_) return { ok: false, error: 'ai_day_limit' };
    cache.put(k, String(n + 1), 86400);
    return { ok: true, run: { app: true, userId: user.id, text: text, lang: lang } };
  }
  if (intent === 'help' && waIsQuestion_(intent, text, false)) return { ok: true, ai: false, intent: 'help', unknown: true };
  if (intent === 'help' && !waPlace_(who, text)) return { ok: true, ai: ready, intent: 'help', hello: true };
  if (intent === 'help' || ((intent === 'report' || intent === 'cash') && waPlace_(who, text))) intent = intent === 'cash' ? 'collect' : 'yday';
  var said = waAnswer_(who, intent, card, req.tap === true ? '' : text), sp = card.spec || null;
  return { ok: true, ai: ready, intent: intent, text: waAiTidy_(String(said || '')).slice(0, 6000),
    card: sp ? { title: sp.title, sub: sp.sub, big: sp.big, unit: sp.unit, bigLabel: sp.bigLabel, rows: sp.rows } : null };
}
// stock, profit and the branches not entered yet, answered from the assistant's own tools without the AI
function appEasy_(who, text, lang) {
  var s = String(text).toLowerCase().replace(/[\u064B-\u0652\u0640]/g, ''), y = yesterdayRiyadh_(), pl = waPlace_(who, text), inp = {}, r, d;
  if (pl) inp.place = pl.name;
  var k = /مخزون|اسطوان|أسطوان|stock|cylinder|inventory|اسٹاک|سلنڈر/.test(s) ? 'stock' : /ربح|أرباح|ارباح|خسار|profit|margin|منافع|نفع/.test(s) ? 'profit' : /بلا ادخال|بلا إدخال|لم يدخل|لم تدخل|ناقص|missing|not entered|no entries|اندراج نہیں|درج نہیں/.test(s) ? 'missing' : null;
  // "cylinder sales yesterday" asks for sales
  if (!k || (k === 'stock' && /sales|sold|مبيع|بيع|فروخت/.test(s))) return null;
  if (k === 'profit') { inp.date_from = /شهر|month|مہین/.test(s) ? y.slice(0, 8) + '01' : y; inp.date_to = y; } if (k === 'missing') inp = { date: y };
  r = waAiTool_(who, k === 'stock' ? 'stock_now' : k === 'profit' ? 'profit_report' : 'branches_without_entries', inp, { app: true, lang: lang, charts: 0, files: [] });
  if (r && /^branch_only/.test(String(r.error || ''))) return { ok: true, intent: k, kind: k, oneBranch: true };
  if (!r || r.error) return { ok: true, intent: k, kind: k, refused: true };
  d = r.data || {};
  if (k === 'missing' && pl) {
    var mr = (actionMissingEntryBranches_({ date: y }, who).branches || []).filter(function (x) { var l = getById_(SHEETS.LOCATIONS, x.locationId) || {}; return pl.locationId ? l.id === pl.locationId : pl.clusterId ? l.clusterId === pl.clusterId : l.city === pl.city; });
    d = { date: y, count: mr.length, branches: mr.map(function (x) { return waTrName_(x.name || '', lang); }) };
  }
  var out = { ok: true, intent: k, kind: k, place: pl ? pl.name : '' };
  if (k === 'stock') { out.n = d.belowZero || 0; out.total = d.lines || 0; out.rows = (d.stock || []).slice(0, 12).map(function (x) { return [x.item, x.branch, x.onHand, x.belowZero ? 1 : 0]; }); }
  if (k === 'profit') { out.from = inp.date_from; out.to = y; out.big = d.netProfit || 0; out.pct = d.netMarginPct; out.steps = [d.netSalesBeforeVat || 0, d.grossMargin || 0, d.contributionMargin || 0]; out.rows = (d.mostProfitable || []).slice(0, 3).map(function (x) { return [x.branch, '', x.netProfit, 0]; }); out.low = (d.leastProfitable || []).slice(0, 3).map(function (x) { return [x.branch, '', x.netProfit, x.netProfit < 0 ? 1 : 0]; }); }
  if (k === 'missing') { var l = d.branches || d.missing || []; out.day = d.date || y; out.n = d.count != null ? d.count : l.length; out.rows = l.slice(0, 40).map(function (x) { return [typeof x === 'string' ? x : x.branch || x.name || '', x.area || x.areaName || '', null, 1]; }); }
  return out;
}
