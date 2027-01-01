/**
 * Rebuilds the Apps Script global environment under Node's `vm` module so
 * Code.gs / Admin.gs / Collection.gs run unmodified, against an in-memory
 * fake Spreadsheet instead of the real Google Sheet. Same approach as the
 * rental-contracts sibling project's .gs test harness: real code, fake host.
 */
var vm = require('vm');
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var zlib = require('zlib');

// What Google Sheets does to text written with setValues/appendRow: it reads it
// the way a person typing would — '2026-09-30' becomes a date, '08:00' a time,
// '0501234567' the number 501234567, '12/3' a date. A leading apostrophe keeps
// it text (and is not stored). The fake converts the same way, so a write that
// puts a bare date, time or number-like string in a cell shows up in a test.
function sheetValue(v) {
  if (typeof v !== 'string') return v;
  if (v[0] === "'") return v.slice(1);
  var m;
  if ((m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if ((m = v.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/)) && +m[1] <= 12 && +m[2] <= 31)
    return new Date(Date.UTC(m[3] ? +m[3] : 2026, +m[1] - 1, +m[2]));
  if ((m = v.match(/^(\d{1,2}):(\d{2})$/))) return new Date(Date.UTC(1899, 11, 30, +m[1], +m[2]));
  if (/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(v)) return Number(v);
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return v;
}

function makeSheet(name, svcCalls, registry) {
  var rows = []; // array of [id, jsonString, updatedAtIso]
  return {
    name: name,
    // `rows` holds every appended row INCLUDING the header (appendRow is
    // used for both), so it already equals the real sheet's last-row
    // number 1:1 — row r (1-indexed) is rows[r-1]. No "+1 for header": that
    // was double-counting it and let the header itself leak back out as a
    // phantom data row (id:"id", data:"data", updatedAt:"updatedAt").
    getLastRow: function () { return rows.length; },
    setFrozenRows: function () {},
    getRange: function (r1, c1, numRows, numCols) {
      return {
        getValues: function () {
          if (svcCalls) svcCalls.sheetRead++;
          var out = [];
          for (var i = 0; i < numRows; i++) {
            var rowIndex = r1 - 1 + i;
            out.push(rows[rowIndex] ? rows[rowIndex].slice(c1 - 1, c1 - 1 + numCols) : ['', '', '']);
          }
          return out;
        },
        setValues: function (vals) {
          for (var i = 0; i < vals.length; i++) {
            var rowIndex = r1 - 1 + i;
            var full = rows[rowIndex] || ['', '', ''];
            for (var j = 0; j < vals[i].length; j++) full[c1 - 1 + j] = sheetValue(vals[i][j]);
            rows[rowIndex] = full;
          }
        }
      };
    },
    getName: function () { return name; },
    // renaming a tab is how the app archives a round of movement
    // Google Sheets refuses a second tab with the same name; so does the stub,
    // or a clash would silently overwrite one tab with another here.
    setName: function (n) {
      if (registry && registry[n] && registry[n] !== this) throw new Error('A sheet with the name "' + n + '" already exists. Please enter another name.');
      if (registry) { delete registry[name]; registry[n] = this; }
      name = n; return this;
    },
    appendRow: function (arr) { rows.push(arr.map(sheetValue)); },
    deleteRow: function (r) { rows.splice(r - 1, 1); },
    _rows: rows
  };
}

function buildContext() {
  var sheets = {};
  var scriptProps = {};
  var cache = {};
  var driveFiles = {};
  var driveFolders = {};
  var mailLog = [];
  var idCounter = 0;
  // Counts round trips to Google services, so tests can pin down how many a request makes.
  var svcCalls = { getProperty: 0, getProperties: 0, cacheGet: 0, sheetRead: 0 };

  var SpreadsheetApp = {
    flush: function () {},
    getActiveSpreadsheet: function () {
      return {
        getSheetByName: function (name) { return sheets[name] || null; },
        insertSheet: function (name) { var s = makeSheet(name, svcCalls, sheets); sheets[name] = s; return s; },
        getSheets: function () { return Object.keys(sheets).map(function (k) { return sheets[k]; }); },
        deleteSheet: function (s) { Object.keys(sheets).forEach(function (k) { if (sheets[k] === s) delete sheets[k]; }); }
      };
    }
  };

  var PropertiesService = {
    getScriptProperties: function () {
      return {
        getProperty: function (k) { svcCalls.getProperty++; return scriptProps.hasOwnProperty(k) ? scriptProps[k] : null; },
        getProperties: function () { svcCalls.getProperties++; var out = {}; for (var k in scriptProps) if (scriptProps.hasOwnProperty(k)) out[k] = scriptProps[k]; return out; },
        setProperty: function (k, v) { scriptProps[k] = v; },
        setProperties: function (o) { for (var k in o) if (o.hasOwnProperty(k)) scriptProps[k] = String(o[k]); }
      };
    }
  };

  var CacheService = {
    getScriptCache: function () {
      return {
        get: function (k) { svcCalls.cacheGet++; return cache.hasOwnProperty(k) ? cache[k] : null; },
        put: function (k, v) {
          // Mirror the real 100KB-per-value limit so oversized writes fail here too.
          if (Buffer.byteLength(String(v), 'utf8') > 100 * 1024) throw new Error('Argument too large');
          cache[k] = v;
        },
        getAll: function (keys) { var out = {}; keys.forEach(function (k) { if (cache.hasOwnProperty(k)) out[k] = cache[k]; }); return out; },
        putAll: function (obj) {
          for (var k in obj) {
            if (Buffer.byteLength(String(obj[k]), 'utf8') > 100 * 1024) throw new Error('Argument too large');
            cache[k] = obj[k];
          }
        },
        remove: function (k) { delete cache[k]; }
      };
    }
  };

  // One script lock, as in Apps Script: waitLock does nothing while this
  // execution already holds it, releaseLock frees it, hasLock reports it.
  var LOCK_ = { held: false, acquired: 0 };
  var LockService = {
    getScriptLock: function () {
      return {
        waitLock: function () { if (!LOCK_.held) { LOCK_.held = true; LOCK_.acquired++; } },
        tryLock: function () { if (!LOCK_.held) { LOCK_.held = true; LOCK_.acquired++; } return true; },
        hasLock: function () { return LOCK_.held; },
        releaseLock: function () { LOCK_.held = false; }
      };
    }
  };

  function toBuf(x) { return Buffer.isBuffer(x) ? x : Buffer.from(x); }

  var Utilities = {
    // shaped like the real one: the server keeps the first 8 characters as a
    // token's random part, and a counter prefix made those equal past 999
    getUuid: function () { idCounter++; return crypto.randomUUID(); },
    computeHmacSha256Signature: function (payload, key) {
      return Array.from(crypto.createHmac('sha256', toBuf(key)).update(toBuf(payload)).digest());
    },
    // RS256 for the push service account's JWT (2026-10-26): Apps Script signs with the
    // PEM private key and returns the signature as a byte array, as this does
    computeRsaSha256Signature: function (value, key) {
      return Array.from(crypto.createSign('RSA-SHA256').update(toBuf(value)).sign(String(key)));
    },
    base64EncodeWebSafe: function (bytesOrStr) {
      var buf = Array.isArray(bytesOrStr) ? Buffer.from(bytesOrStr) : Buffer.from(String(bytesOrStr));
      return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    base64DecodeWebSafe: function (str) {
      var b64 = str.replace(/-/g, '+').replace(/_/g, '/');
      return Array.from(Buffer.from(b64, 'base64'));
    },
    // enough of formatDate for the patterns this app uses (yyyy-MM-dd, HHmm)
    formatDate: function (d, tz, fmt) {
      function p(x){ return (x<10?'0':'')+x; }
      return String(fmt)
        .replace('yyyy', d.getFullYear())
        .replace('MM', p(d.getMonth()+1))
        .replace('dd', p(d.getDate()))
        .replace('HH', p(d.getHours()))
        .replace('mm', p(d.getMinutes()))
        .replace('ss', p(d.getSeconds()));
    },
    base64Encode: function (bytes) { return Buffer.from(bytes).toString('base64'); },
    // what the big-value cache uses (cachePutBig_): a blob in, a blob out, as the real ones
    gzip: function (blob) { return Utilities.newBlob(Array.from(zlib.gzipSync(Buffer.from(blob.getBytes()))), 'application/x-gzip'); },
    ungzip: function (blob) { return Utilities.newBlob(Array.from(zlib.gunzipSync(Buffer.from(blob.getBytes())))); },
    base64Decode: function (str) { return Array.from(Buffer.from(str, 'base64')); },
    newBlob: function (bytesOrStr, mime, name) {
      var buf = Array.isArray(bytesOrStr) ? Buffer.from(bytesOrStr) : Buffer.from(String(bytesOrStr));
      var blobName = name || 'blob';
      return {
        getDataAsString: function () { return buf.toString('utf8'); },
        getBytes: function () { return Array.from(buf); },
        setName: function (n) { blobName = n; return this; },
        getName: function () { return blobName; }
      };
    }
  };

  var MailApp = { sendEmail: function (to, subject, body, opts) { mailLog.push({ to: to, subject: subject, body: body, html: opts && opts.htmlBody || null }); } };
  // Tests swap urlFetch.responder to simulate Microsoft's token/sendMail
  // endpoints; every request is recorded in urlFetch.log.
  var urlFetch = { log: [], responder: function () { return { code: 404, body: '{}' }; } };
  var UrlFetchApp = {
    fetch: function (url, options) {
      urlFetch.log.push({ url: url, options: options || {} });
      var r = urlFetch.responder(url, options || {});
      return { getResponseCode: function () { return r.code; }, getContentText: function () { return r.body; } };
    },
    // several requests in one round trip, as the push sender batches a person's devices;
    // like the real one, a responder that throws fails the whole call
    fetchAll: function (requests) {
      urlFetch.fetchAllCalls = (urlFetch.fetchAllCalls || 0) + 1;
      return requests.map(function (q) { var o = {}; for (var k in q) if (k !== 'url') o[k] = q[k]; return UrlFetchApp.fetch(q.url, o); });
    }
  };
  // Google Translate as the script sees it: tests read .log and can set .fail
  var translate = { log: [], fail: false };
  var LanguageApp = {
    translate: function (text, from, to) {
      translate.log.push({ text: text, from: from, to: to });
      if (translate.fail) throw new Error('Service invoked too many times: translate');
      return String(text).split('\n').map(function (l) { return to.toUpperCase() + ':' + l; }).join('\n');
    }
  };
  var GmailApp = {
    sendEmail: function (to, subject, body, options) {
      mailLog.push({ to: to, subject: subject, body: body, from: options && options.from, fromName: options && options.name });
    }
  };

  function makeFile(id, blob) {
    var name = blob.getName ? blob.getName() : 'file';
    return {
      id: id,
      setSharing: function () { return this; },
      getId: function () { return id; },
      getBlob: function () { return blob; },
      getMimeType: function () { return 'application/octet-stream'; },
      getName: function () { return name; }
    };
  }

  var DriveApp = {
    Access: { PRIVATE: 'PRIVATE' }, Permission: { NONE: 'NONE' },
    createFolder: function (name) {
      idCounter++;
      var id = 'folder-' + idCounter;
      var folder = {
        getId: function () { return id; },
        createFile: function (blob) {
          idCounter++;
          var fid = 'file-' + idCounter;
          var f = makeFile(fid, blob);
          driveFiles[fid] = f;
          return f;
        }
      };
      driveFolders[id] = folder;
      return folder;
    },
    getFolderById: function (id) { if (!driveFolders[id]) throw new Error('no folder'); return driveFolders[id]; },
    getFileById: function (id) { if (!driveFiles[id]) throw new Error('no file'); return driveFiles[id]; }
  };

  var ContentService = {
    MimeType: { JSON: 'JSON' },
    createTextOutput: function (text) {
      return { _text: text, setMimeType: function () { return this; } };
    }
  };

  var triggers = [];
  var ScriptApp = {
    getProjectTriggers: function () { return triggers.slice(); },
    newTrigger: function (handlerFn) {
      var built = { handlerFunction: handlerFn, timeBased: false };
      var builder = {
        timeBased: function () { built.timeBased = true; return builder; },
        everyDays: function (n) { built.everyDays = n; return builder; },
        atHour: function (h) { built.atHour = h; return builder; },
        inTimezone: function (tz) { built.timezone = tz; return builder; },
        create: function () {
          var trigger = { getHandlerFunction: function () { return handlerFn; }, built: built };
          triggers.push(trigger);
          return trigger;
        }
      };
      return builder;
    }
  };

  var sandbox = {
    SpreadsheetApp: SpreadsheetApp, PropertiesService: PropertiesService, CacheService: CacheService,
    LockService: LockService, Utilities: Utilities, MailApp: MailApp, GmailApp: GmailApp, UrlFetchApp: UrlFetchApp, DriveApp: DriveApp, LanguageApp: LanguageApp,
    ContentService: ContentService, ScriptApp: ScriptApp, Logger: { log: function () {} },
    console: console
  };

  var files = ['Code.gs', 'Admin.gs', 'Collection.gs', 'Reconciliation.gs', 'Risk.gs', 'MicrosoftMail.gs', 'Inventory.gs', 'Costing.gs', 'Customers.gs', 'Notify.gs', 'Push.gs', 'WhatsApp.gs', 'Odoo.gs', 'ContractTemplate.gs', 'Contracts.gs', 'CustomerCompanies.gs', 'BaseRecords.gs'];
  var src = files.map(function (f) { return fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); }).join('\n');
  var context = vm.createContext(sandbox);
  vm.runInContext(src, context, { filename: 'apps-script-bundle.js' });
  // the suites' sample data runs back to 2020; the live books start on 1 January 2026 (Costing.gs BOOKS_START_),
  // which its own tests set back on purpose
  context.BOOKS_START_ = '2020-01-01';

  context._debug = { sheets: sheets, scriptProps: scriptProps, cache: cache, mailLog: mailLog, urlFetch: urlFetch, translate: translate, svcCalls: svcCalls, lock: LOCK_ };
  return context;
}

module.exports = { buildContext: function () { var c = buildContext(); c.PURCHASE_GATE_FROM_ = '2099-01-01';
    // admin and finance must use two-step sign-in (Code.gs TFA_REQUIRED_ROLES_). Off in the test builds, which sign in as
    // admin hundreds of times with a password; tests/run.js turns it on for its own section, and the mock
    // server after its seeding with BGC_TFA_REQUIRED=1
    c.TFA_REQUIRED_ROLES_ = []; return c; } };
