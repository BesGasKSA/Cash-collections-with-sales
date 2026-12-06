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
var WA_RATE_N_ = 20, WA_RATE_SEC_ = 600;      // messages a person may send the bot in ten minutes
var WA_NOTICE_DEDUPE_SEC_ = 600;              // the same alert to the same person once in ten minutes

function waProps_() {
  var p = scriptProps_();
  return {
    token: p.WA_TOKEN || '', phoneId: p.WA_PHONE_ID || '', lang: p.WA_LANG || 'ar',
    appSecret: p.WA_APP_SECRET || '', notice: p.WA_NOTICE_TEMPLATE || '',
    roles: String(p.WA_NOTICE_ROLES || 'collector').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
    bot: p.WA_BOT !== 'off', verify: p.WA_VERIFY_TOKEN || ''
  };
}
function waCanSend_(c) { c = c || waProps_(); return !!(c.token && c.phoneId); }
// the token Meta's webhook form asks for, made once
function waVerifyToken_() {
  var v = scriptProps_().WA_VERIFY_TOKEN;
  if (!v) { v = 'bgc-' + Utilities.getUuid().replace(/-/g, '').slice(0, 24); setScriptProp_('WA_VERIFY_TOKEN', v); }
  return v;
}

// One POST to the Cloud API. Never throws: {ok, code, error}.
function waPost_(payload) {
  var c = waProps_();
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
    if (!u || !u.phone || u.active === false || !o || o.ev === 'collector_receive') return false;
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
        // a message to another number on the same Meta account is not ours
        if (!v || !Array.isArray(v.messages) || (c.phoneId && v.metadata && v.metadata.phone_number_id && String(v.metadata.phone_number_id) !== String(c.phoneId))) return;
        v.messages.forEach(function (m) { if (waHandleMessage_(m, c)) out.handled++; });
      });
    });
  } catch (err) {
    try { logAudit_('whatsapp_webhook_error', 'system', String(err && err.message || err).slice(0, 300)); } catch (e2) {}
  }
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
  if (cache) {
    var rk = 'war_' + user.id, n = Number(cache.get(rk) || 0) + 1;
    cache.put(rk, String(n), WA_RATE_SEC_);
    if (n > WA_RATE_N_) { if (n === WA_RATE_N_ + 1) waSendText_(m.from, waT_(userLang_(user)).slow); return false; }
  }
  var text = m.type === 'text' && m.text ? m.text.body
    : m.type === 'interactive' && m.interactive ? ((m.interactive.button_reply || m.interactive.list_reply || {}).id || '')
    : m.type === 'button' && m.button ? (m.button.payload || m.button.text || '') : '';
  var intent = waIntent_(text);
  var reply = waAnswer_(user, intent);
  var r = waSendText_(m.from, reply);
  logAudit_('whatsapp_bot', user.id, intent + (r.ok ? '' : ' (reply failed ' + (r.code || '') + ')'));
  return true;
}

// ---------- The chatbot's words ----------
var WA_T_ = {
  ar: {
    hi: 'أهلاً {name} 👋\nأنا مساعد تحصيل النقدية في شركة الناقل الأفضل للغاز. أرسل رقم ما تريد:',
    menu: { pending: 'ما ينتظرك الآن', cash: 'نقديتي (المستلم، بانتظار الاستلام، الموجود معي)', today: 'مبيعات اليوم', yday: 'مبيعات أمس', help: 'هذه القائمة' },
    pending0: '✅ لا شيء ينتظرك الآن.', pendingH: '📋 ما ينتظرك الآن:',
    cashH: '💰 نقديتك:', heldNow: 'معك الآن (مستلَم ولم يُسلَّم بعد)', toReceive: 'بانتظار استلامك', gotToday: 'استلمته اليوم', depToday: 'أودعته اليوم', disputes: 'خلافات مفتوحة تخصك', notDep: 'غير مودَع في الشركة كلها',
    salesH: '📊 مبيعات {day} ({scope}):', salesNone: 'لا مبيعات مسجلة لـ {day} ({scope}).', gross: 'إجمالي المبيعات', cashS: 'نقداً', card: 'شبكة/بطاقة', credit: 'آجل', net: 'صافي النقد المستحق', top: 'أعلى الفروع',
    today: 'اليوم', yday: 'أمس', scopeAll: 'كل الفروع', scopeArea: 'فروع منطقتك', scopeBranch: 'فرعك',
    noSales: 'تقارير المبيعات ليست ضمن صلاحيات دورك. يمكنك سؤالي عمّا ينتظرك أو عن نقديتك.',
    sar: 'ريال', more: '\nللتفاصيل افتح التطبيق: {link}', slow: 'رسائل كثيرة خلال وقت قصير. حاول بعد دقائق.',
    kinds: { confirm_receipt: 'استلام نقدية مُرسلة إليك', deputy_validate: 'طلبات تحصيل بانتظار اعتمادك', deputy_batch: 'رفعات مناطق بانتظار اعتمادك', returned_fix: 'طلبات أُعيدت إليك للتصحيح', batch_rejected: 'رفعة رُفضت', send_ready: 'نقدية جاهزة لترسلها', car_handover: 'تسليم سيارة', dispute_open: 'خلافات مفتوحة', second_approval: 'موافقات ثانية', deposit_due: 'نقدية يجب إيداعها في البنك', purchases_due: 'مشتريات اليوم بانتظارك', count_approve: 'جرد بانتظار موافقتك', count_recount: 'جرد مطلوب إعادته', stock_short: 'مبيعات بلا مخزون', risk_high: 'بلاغات عالية الخطورة' }
  },
  en: {
    hi: 'Hello {name} 👋\nI am the Best Gas cash-collection assistant. Send the number of what you need:',
    menu: { pending: 'What is waiting for me', cash: 'My cash (received, to receive, holding)', today: 'Sales today', yday: 'Sales yesterday', help: 'This menu' },
    pending0: '✅ Nothing is waiting for you right now.', pendingH: '📋 Waiting for you now:',
    cashH: '💰 Your cash:', heldNow: 'Holding now (received, not passed on)', toReceive: 'Waiting for you to receive', gotToday: 'Received today', depToday: 'Deposited today', disputes: 'Open disputes involving you', notDep: 'Not deposited, whole company',
    salesH: '📊 Sales {day} ({scope}):', salesNone: 'No sales recorded {day} ({scope}).', gross: 'Total sales', cashS: 'Cash', card: 'Card', credit: 'Credit', net: 'Net cash owed', top: 'Top branches',
    today: 'today', yday: 'yesterday', scopeAll: 'all branches', scopeArea: 'your area', scopeBranch: 'your branch',
    noSales: 'Sales reports are not part of your role. You can ask me what is waiting for you or about your cash.',
    sar: 'SAR', more: '\nDetails in the app: {link}', slow: 'Too many messages in a short time. Please try again in a few minutes.',
    kinds: { confirm_receipt: 'Cash sent to you to receive', deputy_validate: 'Collection requests to approve', deputy_batch: 'Area uploads to approve', returned_fix: 'Requests returned to you to fix', batch_rejected: 'Upload rejected', send_ready: 'Cash ready for you to send', car_handover: 'Car handover', dispute_open: 'Open disputes', second_approval: 'Second approvals', deposit_due: 'Cash to deposit at the bank', purchases_due: 'Today\'s purchases', count_approve: 'Stock counts to approve', count_recount: 'Counts to redo', stock_short: 'Sales without stock', risk_high: 'High-risk reports' }
  },
  ur: {
    hi: 'السلام علیکم {name} 👋\nمیں بیسٹ گیس کیش کلیکشن اسسٹنٹ ہوں۔ جو چاہیے اس کا نمبر بھیجیں:',
    menu: { pending: 'میرے لیے کیا باقی ہے', cash: 'میری نقدی (وصول، وصول کرنی ہے، میرے پاس)', today: 'آج کی فروخت', yday: 'کل کی فروخت', help: 'یہ فہرست' },
    pending0: '✅ اس وقت آپ کے لیے کچھ باقی نہیں۔', pendingH: '📋 آپ کے لیے باقی:',
    cashH: '💰 آپ کی نقدی:', heldNow: 'اس وقت آپ کے پاس', toReceive: 'وصول کرنی ہے', gotToday: 'آج وصول کی', depToday: 'آج جمع کرائی', disputes: 'آپ سے متعلق کھلے تنازعات', notDep: 'پوری کمپنی میں جمع نہیں ہوئی',
    salesH: '📊 فروخت {day} ({scope}):', salesNone: '{day} کوئی فروخت درج نہیں ({scope})۔', gross: 'کل فروخت', cashS: 'نقد', card: 'کارڈ', credit: 'ادھار', net: 'واجب الادا خالص نقدی', top: 'سب سے زیادہ برانچیں',
    today: 'آج', yday: 'کل', scopeAll: 'تمام برانچیں', scopeArea: 'آپ کا علاقہ', scopeBranch: 'آپ کی برانچ',
    noSales: 'فروخت کی رپورٹ آپ کے کردار میں شامل نہیں۔ آپ باقی کام یا اپنی نقدی کے بارے میں پوچھ سکتے ہیں۔',
    sar: 'ریال', more: '\nتفصیل ایپ میں: {link}', slow: 'کم وقت میں بہت پیغامات۔ چند منٹ بعد کوشش کریں۔',
    kinds: { confirm_receipt: 'آپ کو بھیجی گئی نقدی وصول کریں', deputy_validate: 'منظوری کے لیے درخواستیں', deputy_batch: 'منظوری کے لیے اپ لوڈ', returned_fix: 'درستی کے لیے واپس', batch_rejected: 'اپ لوڈ مسترد', send_ready: 'بھیجنے کے لیے تیار نقدی', car_handover: 'گاڑی کی حوالگی', dispute_open: 'کھلے تنازعات', second_approval: 'دوسری منظوری', deposit_due: 'بینک میں جمع کرانی ہے', purchases_due: 'آج کی خریداری', count_approve: 'گنتی کی منظوری', count_recount: 'دوبارہ گنتی', stock_short: 'اسٹاک کے بغیر فروخت', risk_high: 'زیادہ خطرے کی رپورٹیں' }
  }
};
function waT_(lang) { return WA_T_[lang] || WA_T_.en; }
var WA_MENU_ = ['pending', 'cash', 'today', 'yday'];

// What the person asked, from a digit or a few words in any of the three languages.
function waIntent_(text) {
  var s = String(text || '').replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
    .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
    .replace(/[ً-ْـ]/g, '').toLowerCase().trim();
  if (/^[1-4]$/.test(s)) return WA_MENU_[Number(s) - 1];
  if (/yesterday|أمس|امس|البارح|کل کی|گزشتہ/.test(s)) return 'yday';
  if (/sales|sale|مبيع|بيع|فروخت/.test(s)) return 'today';
  if (/pending|wait|todo|task|ينتظر|انتظار|مطلوب|مهام|معلق|باقی|زیر التوا/.test(s)) return 'pending';
  if (/cash|money|balance|held|deposit|نقد|رصيد|فلوس|مبلغ|ايداع|إيداع|نقدی|رقم|بیلنس/.test(s)) return 'cash';
  return 'help';
}

function waMoney_(n) { return nmMoney_(Number(n || 0)); }

// The answer, built only from the app's own scoped reads, called with this user.
function waAnswer_(user, intent) {
  var lang = userLang_(user), T = waT_(lang), lines = [];
  var link = DEFAULT_APP_URL;
  resetExecMemo_();
  setActiveArea_(user, null);
  try {
    if (intent === 'pending') {
      var pa = actionMyPendingActions_({}, user), by = Object.create(null), order = [];
      ((pa && pa.items) || []).forEach(function (it) {
        if (!by[it.kind]) { by[it.kind] = { count: 0, amount: 0 }; order.push(it.kind); }
        by[it.kind].count += Number(it.count || 0); by[it.kind].amount += Number(it.amount || 0);
      });
      if (!order.length) lines.push(T.pending0);
      else {
        lines.push(T.pendingH);
        order.forEach(function (k) { var x = by[k]; lines.push('• ' + (T.kinds[k] || k) + ': ' + x.count + (x.amount > 0.004 ? ' — ' + waMoney_(x.amount) + ' ' + T.sar : '')); });
      }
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
      lines.push(T.cashH);
      lines.push('• ' + T.heldNow + ': ' + waMoney_(d.heldAmount) + ' ' + T.sar);
      lines.push('• ' + T.toReceive + ': ' + toRec.length + (toRec.length ? ' — ' + waMoney_(toRec.reduce(function (s, h) { return s + Number(h.amount || 0); }, 0)) + ' ' + T.sar : ''));
      lines.push('• ' + T.gotToday + ': ' + waMoney_(gotToday) + ' ' + T.sar);
      if (user.role === 'collector' || depToday) lines.push('• ' + T.depToday + ': ' + waMoney_(depToday) + ' ' + T.sar);
      if ((d.disputedInvolvingMe || []).length) lines.push('• ' + T.disputes + ': ' + d.disputedInvolvingMe.length);
      if (d.companyOutstanding != null) lines.push('• ' + T.notDep + ': ' + waMoney_(d.companyOutstanding) + ' ' + T.sar);
      lines.push(fill_(T.more, { link: link }));
    } else if (intent === 'today' || intent === 'yday') {
      var day = intent === 'today' ? todayRiyadh_() : yesterdayRiyadh_();
      var rep = actionSalesReport_({ dateFrom: day, dateTo: day }, user);
      if (!rep || !rep.ok) return T.noSales;
      var scope = isCompanyWide_(user.role) ? T.scopeAll : user.role === 'cluster_manager' ? T.scopeArea : T.scopeBranch;
      var tt = rep.totals || {}, cashS = Number(tt.storeCash || 0) + Number(tt.carCash || 0) + Number(tt.posCash || 0), gross = cashS + Number(tt.posSales || 0);
      var dayWord = intent === 'today' ? T.today : T.yday;
      if (!(rep.byLocation || []).length) lines.push(fill_(T.salesNone, { day: dayWord, scope: scope }));
      else {
        lines.push(fill_(T.salesH, { day: dayWord + ' ' + day, scope: scope }));
        lines.push('• ' + T.gross + ': ' + waMoney_(gross) + ' ' + T.sar);
        lines.push('• ' + T.cashS + ': ' + waMoney_(cashS) + ' ' + T.sar);
        lines.push('• ' + T.card + ': ' + waMoney_(tt.posSales) + ' ' + T.sar);
        if (Number(tt.creditSales || 0) > 0.004) lines.push('• ' + T.credit + ': ' + waMoney_(tt.creditSales) + ' ' + T.sar);
        lines.push('• ' + T.net + ': ' + waMoney_(tt.netCashOwed) + ' ' + T.sar);
        var rows = (rep.byLocation || []).slice().map(function (r) { var x = r.totals || {}; return { name: r.name || '', v: Number(x.storeCash || 0) + Number(x.carCash || 0) + Number(x.posCash || 0) + Number(x.posSales || 0) }; })
          .sort(function (a, b) { return b.v - a.v; });
        if (rows.length > 1) { lines.push('', T.top + ':'); rows.slice(0, 5).forEach(function (r) { lines.push('• ' + r.name + ': ' + waMoney_(r.v)); }); }
      }
      lines.push(fill_(T.more, { link: link }));
    } else {
      lines.push(fill_(T.hi, { name: firstName_(user.name) }));
      WA_MENU_.forEach(function (k, i) { lines.push((i + 1) + ' - ' + T.menu[k]); });
    }
  } catch (err) {
    // a refusal from a scoped action (forbidden, and the like) is not an error to show
    var msg = String(err && err.message || err);
    if (/^[a-z_]+$/.test(msg)) return T.noSales;
    throw err;
  }
  return lines.join('\n');
}

// ---------- Admin ----------
// what the settings card shows; never a token or the app secret
function waAdminView_() {
  var c = waProps_();
  return {
    ok: true, configured: !!(c.token && c.phoneId), tokenSet: !!c.token, appSecretSet: !!c.appSecret,
    phoneId: c.phoneId, lang: c.lang, template: scriptProps_().WA_TEMPLATE || '', notice: c.notice || WA_NOTICE_DEFAULT_,
    roles: c.roles, bot: c.bot, verifyToken: waVerifyToken_(), chatReady: !!(c.token && c.phoneId && c.appSecret && c.bot)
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
