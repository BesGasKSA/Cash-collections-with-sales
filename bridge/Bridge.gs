/**
 * Best Gas cash collection: the Google "bridge" for the server on Supabase.
 *
 * A small, separate Apps Script project owned by the same Google account as today's Sheet and
 * Drive folder. It keeps everything Google already gives the company for free:
 *   - sends the app's mail (MailApp, the same sender and daily quota as today);
 *   - keeps deposit slips and الموازنة photos in the same Drive folder as today;
 *   - Google Translate for new names in English and Urdu;
 *   - every night, copies every table of the database into a new Google Sheet (7 kept), checks
 *     each table's row count and SHA-256 against the server, and emails the admin if anything
 *     is off. The copy has the live Sheet's own shape ([id, data, updatedAt] per tab), so it is
 *     also the way back: restoreBackupToSheet_() writes one into a Sheet the old backend can run on.
 *
 * Script Properties (Project Settings > Script properties):
 *   BRIDGE_SECRET         long random text; the same value goes in the server's .env
 *   SERVER_URL            the server's address, e.g. https://api.example.com
 *   DEPOSITS_FOLDER_ID    the Drive folder the live app uses today (copy it from the live project)
 *   BACKUP_FOLDER_ID      a Drive folder for the nightly copies (setup() makes one if empty)
 *   BACKUP_ALERT_EMAIL    who hears about a failed or mismatched backup
 *   LIVE_SHEET_ID         the live Sheet (for the move: tools/import-live.mjs reads it through here)
 *   PROPS_FILE_ID         the Drive file live-export-props.gs wrote (the live script properties)
 * Run setup() once from the editor: it creates the 02:00 trigger and a secret if none is set.
 * Deploy > New deployment > Web app: execute as Me, access Anyone. Its /exec URL is BRIDGE_URL.
 */

var BACKUP_KEEP_DAYS = 7;
var CELL_MAX = 49000;   // a Sheets cell holds 50,000 characters; longer data continues in the next column

function props_() { return PropertiesService.getScriptProperties(); }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function sameSecret_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b) return false;
  var ha = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, a);
  var hb = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b);
  var d = 0; for (var i = 0; i < ha.length; i++) d |= ha[i] ^ hb[i];
  return d === 0;
}

function doGet() { return out_({ ok: true, service: 'bestgas-bridge', files: 1 }); }   // files: this version attaches files to an email

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'bad_request' }); }
  if (!req || !sameSecret_(req.secret, props_().getProperty('BRIDGE_SECRET'))) return out_({ ok: false, error: 'forbidden' });
  try {
    if (req.op === 'mail') return out_(mail_(req.msg || {}));
    if (req.op === 'filePut') return out_(filePut_(req));
    if (req.op === 'fileGet') return out_(fileGet_(req));
    if (req.op === 'exportTabs') return out_(exportTabs_());
    if (req.op === 'exportTab') return out_(exportTab_(String(req.tab || '')));
    if (req.op === 'exportProps') return out_(exportProps_());
    if (req.op === 'translate') return out_({ ok: true, text: LanguageApp.translate(String(req.text || ''), String(req.from || ''), String(req.to || '')) });
    return out_({ ok: false, error: 'unknown_op' });
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err).slice(0, 200) });
  }
}

// ---------- mail ----------
function mail_(m) {
  var to = String(m.to || '').trim();
  if (!to) return { ok: true, skipped: true };
  var o = { to: to, subject: String(m.subject || ''), body: String(m.body || '') };
  if (m.html) o.htmlBody = String(m.html);
  if (m.name) o.name = String(m.name);
  if (m.replyTo) o.replyTo = String(m.replyTo);
  // files with the message (2026-12-28, the daily newspaper): [{name, mime, b64}]; the answer says how many went
  var files = (m.attachments || []).map(function (f) { return Utilities.newBlob(Utilities.base64Decode(f.b64), String(f.mime || 'application/octet-stream'), String(f.name || 'file')); });
  if (files.length) o.attachments = files;
  MailApp.sendEmail(o);
  return { ok: true, attached: files.length };
}

// ---------- slips ----------
function slipsFolder_() {
  var id = props_().getProperty('DEPOSITS_FOLDER_ID');
  if (!id) throw new Error('DEPOSITS_FOLDER_ID not set');
  return DriveApp.getFolderById(id);
}
// the server names a new file by its path (slips/2026-12/sb-<uuid>); the name keeps it findable
function slipName_(path) { return String(path).replace(/[\/\\]/g, '_'); }

function filePut_(req) {
  var path = String(req.path || '');
  if (!/^slips\/\d{4}-\d{2}\/sb-[0-9a-f-]{36}$/.test(path)) return { ok: false, error: 'bad_path' };
  var bytes = Utilities.base64Decode(String(req.b64 || ''));
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) return { ok: false, error: 'file_too_large' };
  var folder = slipsFolder_();
  var name = slipName_(path);
  if (folder.getFilesByName(name).hasNext()) return { ok: true, already: true };   // a retried save
  var file = folder.createFile(Utilities.newBlob(bytes, String(req.mime || 'application/octet-stream'), name));
  file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  return { ok: true, driveId: file.getId() };
}

function fileGet_(req) {
  var path = String(req.path || ''), file = null;
  if (/^drive:[A-Za-z0-9_-]{10,}$/.test(path)) {
    file = DriveApp.getFileById(path.slice(6));
    // only files of the slips folder, never any other file of this Google account
    var inFolder = false, ps = file.getParents(), want = slipsFolder_().getId();
    while (ps.hasNext()) if (ps.next().getId() === want) inFolder = true;
    if (!inFolder) return { ok: false, error: 'not_found' };
  } else {
    var it = slipsFolder_().getFilesByName(slipName_(path));
    if (it.hasNext()) file = it.next();
  }
  if (!file) return { ok: false, error: 'not_found' };
  var blob = file.getBlob();
  return { ok: true, b64: Utilities.base64Encode(blob.getBytes()), name: file.getName(), mime: blob.getContentType() };
}

// ---------- the move: reading the live Sheet as it is ----------
// Read-only. Every tab of the live Sheet, rows as stored: [id, data, updatedAt].
function liveSheet_() {
  var id = props_().getProperty('LIVE_SHEET_ID');
  if (!id) throw new Error('LIVE_SHEET_ID not set');
  return SpreadsheetApp.openById(id);
}
function exportTabs_() {
  return { ok: true, tabs: liveSheet_().getSheets().map(function (sh) { return { name: sh.getName(), rows: Math.max(sh.getLastRow() - 1, 0) }; }) };
}
function cellText_(v) { return v instanceof Date ? v.toISOString() : String(v == null ? '' : v); }
function exportTab_(tab) {
  var sh = liveSheet_().getSheetByName(tab);
  if (!sh) return { ok: false, error: 'not_found' };
  var last = sh.getLastRow();
  var rows = last < 2 ? [] : sh.getRange(2, 1, last - 1, 3).getValues().map(function (r) { return [cellText_(r[0]), cellText_(r[1]), cellText_(r[2])]; });
  return { ok: true, tab: tab, rows: rows };
}
// The live project's Script Properties, written to a Drive file by live-export-props.gs (run once
// in the live project's editor). The two secrets are never in it.
function exportProps_() {
  var id = props_().getProperty('PROPS_FILE_ID');
  if (!id) throw new Error('PROPS_FILE_ID not set');
  var p = JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString('UTF-8'));
  delete p.SECRET; delete p.GRAPH_CLIENT_SECRET;
  return { ok: true, props: p };
}

// ---------- nightly backup ----------
function server_(body) {
  var url = String(props_().getProperty('SERVER_URL') || '').replace(/\/+$/, '');
  if (!url) throw new Error('SERVER_URL not set');
  body.secret = props_().getProperty('BRIDGE_SECRET');
  var r = UrlFetchApp.fetch(url + '/backup', { method: 'post', contentType: 'text/plain', payload: JSON.stringify(body), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('server answered ' + r.getResponseCode() + ' for ' + (body.table || 'the table list'));
  var j = JSON.parse(r.getContentText('UTF-8'));
  if (!j.ok) throw new Error('server: ' + j.error);
  return j;
}

function sha256Hex_(text) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

// [id, data, updatedAt] -> cells, data split over more columns when longer than a cell holds
function toCells_(r) {
  var data = String(r[1] == null ? '' : r[1]), parts = [];
  for (var i = 0; i < data.length; i += CELL_MAX) parts.push(data.slice(i, i + CELL_MAX));
  if (!parts.length) parts.push('');
  return [String(r[0]), parts[0], String(r[2] == null ? '' : r[2])].concat(parts.slice(1));
}

function backupFolder_() {
  var p = props_(), id = p.getProperty('BACKUP_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* made again below */ } }
  var f = DriveApp.createFolder('BestGas Cash Collection - Daily Backups');
  p.setProperty('BACKUP_FOLDER_ID', f.getId());
  return f;
}

function nightlyBackup() {
  var started = new Date(), problems = [], summary = [];
  var stamp = Utilities.formatDate(started, 'Asia/Riyadh', 'yyyy-MM-dd');
  var folder = backupFolder_();
  var name = 'BestGas backup ' + stamp;
  try {
    var list = server_({});
    var ss = SpreadsheetApp.create(name);
    DriveApp.getFileById(ss.getId()).moveTo(folder);
    var first = ss.getSheets()[0];
    list.tables.forEach(function (t) {
      var part = server_({ table: t });
      var check = sha256Hex_(part.rows.map(function (r) { return r[0] + '|' + r[1] + '\n'; }).join(''));
      if (check !== part.sha256) problems.push(t + ': checksum of what arrived differs from the server');
      var sh = ss.insertSheet(t);
      var cells = [['id', 'data', 'updatedAt']].concat(part.rows.map(toCells_));
      var width = cells.reduce(function (m, c) { return Math.max(m, c.length); }, 3);
      cells = cells.map(function (c) { while (c.length < width) c.push(''); return c; });
      if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
      if (sh.getMaxRows() < cells.length) sh.insertRowsAfter(sh.getMaxRows(), cells.length - sh.getMaxRows());
      // every cell as plain text, so nothing is read as a number or a date
      sh.getRange(1, 1, cells.length, width).setNumberFormat('@');
      for (var i = 0; i < cells.length; i += 4000) {
        var chunk = cells.slice(i, i + 4000);
        sh.getRange(i + 1, 1, chunk.length, width).setValues(chunk);
      }
      SpreadsheetApp.flush();
      // read back what the Sheet holds and check it again
      var back = sh.getRange(2, 1, Math.max(cells.length - 1, 1), width).getValues();
      if (cells.length === 1) back = [];
      var backHash = sha256Hex_(back.map(function (c) { return String(c[0]) + '|' + c.slice(1, 2).concat(c.slice(3)).join('') + '\n'; }).join(''));
      if (back.length !== part.count) problems.push(t + ': ' + back.length + ' rows in the Sheet, ' + part.count + ' on the server');
      else if (backHash !== part.sha256) problems.push(t + ': the Sheet copy does not match the server');
      summary.push(t + ' ' + part.count);
    });
    var st = server_({ table: '__settings' });
    var ps = ss.insertSheet('__settings');
    if (st.rows.length) { ps.getRange(1, 1, st.rows.length, 2).setNumberFormat('@').setValues(st.rows.map(function (r) { return [String(r[0]), String(r[1] == null ? '' : r[1])]; })); }
    ss.deleteSheet(first);
    ss.insertSheet('_about', 0).getRange(1, 1, 4, 2).setValues([
      ['made', started.toISOString()], ['tables', String(list.tables.length)],
      ['checks', problems.length ? problems.length + ' problem(s)' : 'every table matches the server (rows and SHA-256)'],
      ['rows', summary.join(', ')]]);
    pruneBackups_(folder);
  } catch (err) {
    problems.push('the backup stopped: ' + (err && err.message || err));
  }
  var p = props_();
  p.setProperty('LAST_BACKUP', JSON.stringify({ at: started.toISOString(), name: name, ok: !problems.length, problems: problems.slice(0, 20) }));
  if (problems.length) {
    var to = p.getProperty('BACKUP_ALERT_EMAIL');
    if (to) MailApp.sendEmail(to, 'Best Gas: the nightly backup needs a look (' + stamp + ')',
      'The copy of the database into Google Sheets found ' + problems.length + ' problem(s):\n\n- ' + problems.join('\n- ') +
      '\n\nThe previous copies are still in the folder "' + folder.getName() + '".');
  }
}

function pruneBackups_(folder) {
  var keep = [], it = folder.getFiles();
  while (it.hasNext()) { var f = it.next(); if (/^BestGas backup \d{4}-\d{2}-\d{2}/.test(f.getName())) keep.push(f); }
  keep.sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });
  keep.slice(BACKUP_KEEP_DAYS).forEach(function (f) { f.setTrashed(true); });   // to Drive's bin: 30 more days there
}

// ---------- the way back ----------
// Writes one backup into a Sheet the old Apps Script backend runs on (the live Sheet, or a copy of
// it). Every table tab is replaced by the backup's rows. Run from the editor only, after reading
// what it will do: restoreBackupToSheet_('<backup spreadsheet id>', '<target sheet id>', 'RESTORE')
function restoreBackupToSheet_(backupId, targetId, confirmWord) {
  if (confirmWord !== 'RESTORE') throw new Error('Type RESTORE as the third argument to confirm.');
  var src = SpreadsheetApp.openById(backupId), dst = SpreadsheetApp.openById(targetId), done = [];
  src.getSheets().forEach(function (sh) {
    var t = sh.getName();
    if (t === '_about' || t === '__settings') return;
    var vals = sh.getDataRange().getValues();
    var rows = vals.slice(1).filter(function (c) { return c[0]; }).map(function (c) {
      return [String(c[0]), String(c[1]) + c.slice(3).join(''), String(c[2])];
    });
    var d = dst.getSheetByName(t) || dst.insertSheet(t);
    d.clearContents();
    var cells = [['id', 'data', 'updatedAt']].concat(rows);
    if (d.getMaxRows() < cells.length) d.insertRowsAfter(d.getMaxRows(), cells.length - d.getMaxRows());
    d.getRange(1, 1, cells.length, 3).setNumberFormat('@');
    for (var i = 0; i < cells.length; i += 4000) { var ch = cells.slice(i, i + 4000); d.getRange(i + 1, 1, ch.length, 3).setValues(ch); }
    done.push(t + ' ' + rows.length);
  });
  Logger.log('Restored: ' + done.join(', ') + '. Script properties (settings) are in the backup\'s __settings tab; copy any that changed by hand.');
  return done;
}

// ---------- once, from the editor ----------
function setup() {
  var p = props_();
  if (!p.getProperty('BRIDGE_SECRET')) p.setProperty('BRIDGE_SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  backupFolder_();
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'nightlyBackup'; });
  if (!has) ScriptApp.newTrigger('nightlyBackup').timeBased().everyDays(1).atHour(2).nearMinute(0).inTimezone('Asia/Riyadh').create();
  Logger.log('Ready. BRIDGE_SECRET is in Script Properties: copy it into the server\'s .env (never into chat or the repo).');
}
