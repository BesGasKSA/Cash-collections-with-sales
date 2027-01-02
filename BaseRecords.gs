/**
 * Base records from one sheet (2026-12-27, the owner): people, cars and POS devices, each at the branch
 * that carries its cost. The sheet is one row per person: ID number, name, position, company, the car's
 * plate or the place of work, the cost centre, who bears the cost, job, status, device number.
 *
 * It is a list of changes, not a mirror of the sheet:
 *  - baseRecordsPlan works the changes out and writes nothing. What it is not sure of is asked, never
 *    guessed: a number one digit away from someone on file is a question, not a new person.
 *  - What the sheet leaves out is never switched off. A role is never changed.
 *  - baseRecordsApply works the same list out again and refuses if it is no longer the one that was
 *    read (`sig`). Cars and devices are written through saveEntity_, so its checks hold (cash in flight
 *    included), each row by itself: what is refused is named and the file can be sent again.
 *  - Every import keeps what each record was before, and baseRecordsUndo puts it back, all or nothing,
 *    only while nothing it wrote has been changed or used since.
 * A picked answer is data, kept with the import (BASE_BATCHES), and answers the same question next time.
 */
var BASE_JOB_TRUCK_ = /شاحن|truck|heavy/i, BASE_JOB_DRIVER_ = /سائق|سايق|driver|دينا/i, BASE_OFFICE_ = /(^|\W)hq(\W|$)|الادار|الإدار|head office/i;
var BASE_LEAVE_ = /اجاز|إجاز|leave|vacation/i, BASE_IDLE_ = /^(صيانة|صيانه|شاغر|شاغره|متوقف|متوقفة|maintenance|vacant|idle|stopped)$/i;
var BASE_AR_ = { A: 'أ', B: 'ب', J: 'ح', D: 'د', R: 'ر', S: 'س', X: 'ص', T: 'ط', E: 'ع', G: 'ق', K: 'ك', L: 'ل', Z: 'م', N: 'ن', H: 'ه', U: 'و', V: 'ى' };
var BASE_FILE_ROWS_ = 600;

function baseDigits_(v) {
  return String(v == null ? '' : v).replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); }).replace(/[\u06F0-\u06F9]/g, function (c) { return String(c.charCodeAt(0) - 0x06F0); });
}
// A Saudi plate however it was typed: 'أ ص ن 1234', 'NXA 1234', '1234-NXA'. Latin letters read the other
// way round. { digits, letters (reading order), key, show } or null when the text is no plate.
function basePlate_(v) {
  var s = baseDigits_(v).replace(/[\u0640\u200B-\u200F\u202A-\u202E]/g, '').toUpperCase(), d = s.match(/\d+/g) || [];
  if (d.length !== 1 || d[0].length > 4) return null;
  var rest = s.replace(/\d+/, ' ').replace(/[\s_\-\/.]+/g, ''), letters = '';
  if (/^[A-Z]+$/.test(rest)) {
    if (rest.length !== 3 || rest.split('').some(function (c) { return !BASE_AR_[c]; })) return null;
    letters = rest.split('').reverse().map(function (c) { return BASE_AR_[c]; }).join('');
  } else if (rest === '' || /^[\u0621-\u064A]{3}$/.test(rest)) letters = rest;
  else return null;
  if (!letters && d[0].length < 3) return null;
  letters = letters.replace(/[اإآٱ]/g, 'أ').replace(/[يى]/g, 'ى').replace(/ة/g, 'ه').replace(/ه/g, 'ه');
  return { digits: d[0], letters: letters, key: d[0] + letters, show: (letters ? letters.split('').join(' ') + ' ' : '') + d[0] };
}
// the plate inside a device's name ('Name/1234 ABC'), the only place it was written before cars had one
function basePlateIn_(label) {
  var s = baseDigits_(label), parts = s.split(/[\/|]/);
  for (var i = 0; i < parts.length; i++) { var p = basePlate_(parts[i]); if (p) return p; }
  var m = /(^|\D)(\d{4})(\D|$)/.exec(s);
  return m ? { digits: m[2], letters: '', key: m[2], show: m[2] } : null;
}
function baseIdOk_(iq) { return /^\d{10}$/.test(iq) || /^[A-Z]{1,2}\d{6,8}$/.test(iq); }
// how many digits two numbers differ by: one typed wrong, left out, added, or two swapped
function baseDist_(a, b) {
  a = String(a); b = String(b);
  if (Math.abs(a.length - b.length) > 2) return 9;
  var d = [], i, j;
  for (i = 0; i <= a.length; i++) { d[i] = [i]; for (j = 1; j <= b.length; j++) d[i][j] = i ? 0 : j; }
  for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
// a name's consonants, so 'سالم علي' and 'Salem Ali' can be put side by side (a hint, never a proof)
var BASE_SK_ = { 'ب': 'b', 'پ': 'b', 'ت': 't', 'ة': '', 'ث': 's', 'ج': 'j', 'چ': 'j', 'ح': 'h', 'خ': 'k', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 's', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'غ': 'g', 'گ': 'g', 'ف': 'f', 'ق': 'k', 'ک': 'k', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h' };
function baseSkel_(name) {
  return String(name || '').toLowerCase().split(/[\s.\-]+/).map(function (w) {
    var o = w.replace(/^ال/, '').split('').map(function (c) { return c >= 'a' && c <= 'z' ? c : BASE_SK_[c] || ''; }).join('');
    o = o.replace(/sh/g, 's').replace(/kh/g, 'k').replace(/gh/g, 'g').replace(/th/g, 's').replace(/ph/g, 'f').replace(/q/g, 'k').replace(/p/g, 'b').replace(/v/g, 'f').replace(/c/g, 'k').replace(/x/g, 'ks').replace(/[aeiouyw]/g, '');
    return o.replace(/(.)\1+/g, '$1');
  }).filter(function (w) { return w.length > 1; });
}
function baseNameScore_(a, b) {
  var x = baseSkel_(a), y = baseSkel_(b), s = 0;
  x.forEach(function (w) { var i = y.indexOf(w); if (i >= 0) { y.splice(i, 1); s += w === 'mhmd' || w === 'ahmd' || w === 'hmd' || w === 'mhd' || w === 'md' ? 0.5 : 2; } });
  return Math.min(4, s);
}
function baseWords_(v) {
  return normalizeName_(baseDigits_(v)).replace(/(\d+)/g, ' $1 ').replace(/[^\u0621-\u064A0-9 ]+/g, ' ').split(/\s+/).map(function (w) {
    return w.replace(/^ال(?=..)/, '').replace(/[ءهايى]+$/, '') || w;
  }).filter(function (w) { return w && w !== 'ح'; });
}
// the branch a text names: every word of the branch is in it, or every word of it is in one branch only
function basePlaceIndex_() {
  var L = readSheet(SHEETS.LOCATIONS).map(function (l) { return { id: l.id, w: baseWords_(l.name), c: baseWords_(l.city) }; });
  function within(a, b) { return a.length > 0 && a.every(function (w) { return b.indexOf(w) >= 0; }); }
  return function (text) {
    var w = baseWords_(text); if (!w.length) return [];
    var hit = L.filter(function (l) { return within(l.w, w); }), top = 0;
    hit.forEach(function (l) { top = Math.max(top, l.w.length); });
    hit = hit.filter(function (l) { return l.w.length === top; });
    if (!hit.length) hit = L.filter(function (l) { return within(w, l.w); });
    // only the city is written: each of its branches is offered (one of them is no answer by itself)
    if (!hit.length) { hit = L.filter(function (l) { return within(w, l.c); }); if (hit.length === 1) hit = []; }
    return hit.map(function (l) { return l.id; });
  };
}
function baseVal_(v) { return v === undefined || v === '' ? null : v; }
function baseSame_(a, b) { return JSON.stringify(baseVal_(a)) === JSON.stringify(baseVal_(b)); }
function baseBatches_() { return readSheet(SHEETS.BASE_BATCHES); }

/** The list of changes for the sheet's rows. Reads only. */
function basePlan_(req) {
  var rows = Array.isArray(req.rows) ? req.rows : [];
  if (!rows.length) return { ok: false, error: 'invalid_input' };
  if (rows.length > BASE_FILE_ROWS_) return { ok: false, error: 'too_many_rows' };
  // the answers given before, then the ones given now
  var picks = Object.create(null), given = req.picks && typeof req.picks === 'object' ? req.picks : {};
  baseBatches_().filter(function (b) { return !b.undoneAt; }).sort(function (a, b) { return a.at < b.at ? -1 : 1; }).forEach(function (b) { safeOwnKeys_(b.picks || {}).forEach(function (k) { picks[k] = b.picks[k]; }); });
  safeOwnKeys_(given).forEach(function (k) { picks[String(k)] = given[k]; });
  function pick(k) { return hasOwn_(picks, k) && picks[k] !== '' && picks[k] != null ? String(picks[k]) : ''; }

  var users = readSheet(SHEETS.USERS), cars = readSheet(SHEETS.CARS), pos = readSheet(SHEETS.POS), stores = readSheet(SHEETS.STORES), locs = readSheet(SHEETS.LOCATIONS);
  var uById = Object.create(null), carById = Object.create(null), posById = Object.create(null), locById = Object.create(null), storeOf = Object.create(null), carOfDriver = Object.create(null), devOf = Object.create(null);
  users.forEach(function (u) { uById[u.id] = u; }); cars.forEach(function (c) { carById[c.id] = c; if (c.active !== false && c.driverUserId && !carOfDriver[c.driverUserId]) carOfDriver[c.driverUserId] = c; });
  pos.forEach(function (p) { posById[p.id] = p; if (p.assignedUserId) (devOf[p.assignedUserId] || (devOf[p.assignedUserId] = [])).push(baseDigits_(p.posId)); }); locs.forEach(function (l) { locById[l.id] = l; }); stores.forEach(function (s) { if (!storeOf[s.locationId]) storeOf[s.locationId] = s; });
  var places = basePlaceIndex_(), items = [], branches = Object.create(null), questions = 0;

  // ---- the rows as read ----
  var R = rows.map(function (r, i) {
    r = r || {};
    function s(k) { return String(r[k] == null ? '' : r[k]).replace(/\s+/g, ' ').trim().slice(0, 200); }
    var o = { n: Number(r.row) || i + 2, iq: normIqama_(r.iqama), name: s('name'), position: s('position'), company: s('company'), place: s('place'), centre: s('centre'), bearer: s('bearer'), job: s('job'), status: s('status'), dev: baseDigits_(s('device')).replace(/\D/g, '') };
    o.plate = basePlate_(o.place); o.leave = BASE_LEAVE_.test(o.status);
    o.idle = !o.iq && BASE_IDLE_.test(o.name); o.office = BASE_OFFICE_.test(o.job);
    o.truck = BASE_JOB_TRUCK_.test(o.job) && !o.dev; o.drives = !!o.plate || BASE_JOB_DRIVER_.test(o.job);
    return o;
  });
  // ---- which branch each cost centre is ----
  function branchOf(text) {
    if (!text) return '';
    var k = 'b:' + normalizeName_(text), b = branches[k];
    if (!b) {
      var hit = places(text), p = pick(k);
      b = branches[k] = { key: k, text: text, rows: 0, options: hit, pick: p, locationId: '' };
      if (p === 'none' || locById[p]) b.locationId = p; else if (BASE_OFFICE_.test(text)) b.locationId = 'none'; else if (hit.length === 1) b.locationId = hit[0];
    }
    return b.locationId;
  }
  R.forEach(function (r) {
    r.cc = branchOf(r.centre); if (r.centre) branches['b:' + normalizeName_(r.centre)].rows++;
    var w = r.place && !r.plate ? places(r.place) : [];
    r.work = w.length === 1 ? w[0] : w.indexOf(r.cc) >= 0 ? r.cc : '';
  });
  Object.keys(branches).forEach(function (k) { if (!branches[k].locationId) questions++; });
  function loc(id) { return id && id !== 'none' ? id : ''; }

  // ---- people ----
  var byIq = Object.create(null), claimed = Object.create(null), seenIq = Object.create(null);
  users.forEach(function (u) { var q = normIqama_(u.iqamaId); if (q) byIq[q] = u; });
  R.forEach(function (r) { if (r.iq && byIq[r.iq]) claimed[byIq[r.iq].id] = r.n; });
  // who on file each unknown row may be. Someone on file goes only to the row that fits them best.
  var maybe = Object.create(null), bestOf = Object.create(null);
  R.forEach(function (r, i) {
    if (r.idle || (!r.name && !r.iq) || (r.iq && byIq[r.iq])) return;
    maybe[i] = users.filter(function (x) { return !claimed[x.id] && x.role !== 'admin' && x.active !== false; }).map(function (x) {
      var q = normIqama_(x.iqamaId), near = r.iq && q ? baseDist_(r.iq, q) : 9, dev = !!r.dev && (devOf[x.id] || []).indexOf(r.dev) >= 0, nm = baseNameScore_(r.name, x.name);
      return { id: x.id, near: near, device: dev, score: (dev ? 3 : 0) + (near <= 1 ? 5 : near === 2 ? 2 : 0) + nm, name: nm };
    }).filter(function (x) { return x.near <= 1 || (x.near === 2 && (x.name || x.device)) || (x.name && x.device) || x.name >= 4; });
    maybe[i].forEach(function (x) { bestOf[x.id] = Math.max(bestOf[x.id] || 0, x.score); });
  });
  function add(it) { it.flags = it.flags || []; items.push(it); if (it.action === 'ask') questions++; return it; }
  R.forEach(function (r, i) {
    if (r.idle || (!r.name && !r.iq)) return;
    var it = { kind: 'person', key: 'p:' + (r.iq || 'n:' + normalizeName_(r.name)), row: r.n, name: r.name, flags: [] }, u = r.iq ? byIq[r.iq] : null;
    r.item = it;
    if (r.iq && seenIq[r.iq]) { it.action = 'blocked'; it.why = 'same_id_twice'; it.other = seenIq[r.iq]; add(it); return; }
    if (r.iq) seenIq[r.iq] = r.n;
    if (r.iq && !/^[12]\d{9}$/.test(r.iq)) it.flags.push('odd_id');
    if (!u) {
      var cands = (maybe[i] || []).filter(function (x) { return !claimed[x.id] && x.score >= bestOf[x.id]; }).sort(function (a, b) { return b.score - a.score; }).slice(0, 4);
      var p = pick(it.key);
      if (p === 'skip') { it.action = 'skip'; it.why = 'picked_skip'; }
      else if (p === 'new' && baseIdOk_(r.iq)) it.action = 'create';
      else if (p && uById[p] && !claimed[p]) { u = uById[p]; it.picked = true; }
      else if (cands.length) { it.action = 'ask'; it.why = 'maybe_same'; it.options = cands; it.canNew = baseIdOk_(r.iq); it.suggest = cands[0].score >= 4 && (!cands[1] || cands[1].score < cands[0].score) ? cands[0].id : ''; }
      else if (!r.iq) { it.action = 'blocked'; it.why = 'no_id'; }
      else if (!baseIdOk_(r.iq)) { it.action = 'blocked'; it.why = 'bad_id'; }
      else if (r.office) { it.action = 'skip'; it.why = 'office'; }
      else it.action = 'create';
      if (it.action === 'create' && !(r.position || r.company)) it.flags.push('no_details');
    }
    if (u) { claimed[u.id] = r.n; it.id = u.id; it.role = u.role; r.uid = u.id; } else if (it.action === 'create') { it.role = r.drives ? 'driver' : 'branch_worker'; r.uid = '@' + it.key; }
    if (!it.action) it.action = 'update';
    if (it.action === 'create' || it.action === 'update') {
      var a = { staff: { position: r.position, company: r.company, centre: r.centre, bearer: r.bearer, job: r.job, place: r.plate ? '' : r.place } }, work = !u || u.role === 'driver' || u.role === 'branch_worker';
      a.onLeave = r.leave;
      if (work && loc(r.cc)) a.locationId = r.cc;
      if (!u) { a.name = r.name; a.iqamaId = r.iq; a.role = it.role; }
      else if (it.picked && baseIdOk_(r.iq)) a.iqamaId = r.iq;
      it.after = a;
      if (work && !loc(r.cc)) it.flags.push('no_branch');
      if (loc(r.work) && loc(r.cc) && r.work !== r.cc) { it.flags.push('two_places'); it.workLocationId = r.work; }
      if (r.leave) it.flags.push('on_leave');
      if (u && r.drives !== (u.role === 'driver') && work) it.flags.push('role_differs');
    }
    add(it);
  });

  // ---- cars ----
  var carKey = Object.create(null), carDig = Object.create(null), known = Object.create(null), usedCar = Object.create(null), groups = Object.create(null), order = [];
  cars.forEach(function (c) { var p = basePlate_(c.plate); if (p) known[c.id] = { p: p, own: true }; });
  pos.forEach(function (d) { if (d.ownerType === 'car' && carById[d.ownerId] && !known[d.ownerId]) { var p = basePlateIn_(d.label); if (p) known[d.ownerId] = { p: p, own: false }; } });
  cars.forEach(function (c) { var k = known[c.id]; if (!k) return; if (k.own) (carKey[k.p.key] || (carKey[k.p.key] = [])).push(c); (carDig[k.p.digits] || (carDig[k.p.digits] = [])).push(c); });
  R.forEach(function (r) { if (!r.plate) return; var g = groups[r.plate.key]; if (!g) { g = groups[r.plate.key] = { p: r.plate, rows: [] }; order.push(g); } g.rows.push(r); });
  order.forEach(function (g) {
    var exact = (carKey[g.p.key] || [])[0], dig = (carDig[g.p.digits] || []).filter(function (c) { return !known[c.id].own; }), c = exact || (dig.length === 1 ? dig[0] : null);
    if (c) { g.car = c; usedCar[c.id] = true; }
  });
  order.forEach(function (g) {
    var r = g.rows.filter(function (x) { return !x.leave && !x.idle && x.uid; })[0] || g.rows.filter(function (x) { return x.uid; })[0] || g.rows[0];
    var it = { kind: 'car', key: 'c:' + g.p.key, row: r.n, name: g.p.show, flags: [] }, c = g.car, p = pick(it.key);
    if (!c && p && carById[p] && !usedCar[p]) { c = carById[p]; usedCar[c.id] = true; }
    if (!c && !p) {
      // the same driver already has a car on file whose plate nobody wrote, or wrote with other digits
      var own = r.uid && carOfDriver[r.uid], other = carDig[g.p.digits] || [];
      var opt = (own && !usedCar[own.id] && !known[own.id] ? [own] : []).concat(other.filter(function (x) { return !usedCar[x.id]; }));
      if (opt.length) { it.action = 'ask'; it.why = 'maybe_same_car'; it.options = opt.map(function (x) { return { id: x.id }; }); it.canNew = true; it.suggest = opt.length === 1 ? opt[0].id : ''; }
    }
    if (p === 'skip') { it.action = 'skip'; it.why = 'picked_skip'; }
    g.item = it; g.rows.forEach(function (x) { x.car = g; });
    if (it.action) { add(it); return; }
    it.action = c ? 'update' : 'create'; it.id = c ? c.id : null; g.ref = c ? c.id : '@' + it.key;
    var idle = g.rows.every(function (x) { return x.idle; }), a = { plate: g.p.show, label: g.p.show };
    if (loc(r.cc)) a.locationId = r.cc;
    var drv = r.uid || '', du = drv && uById[drv];
    if (du && du.role !== 'driver') { it.flags.push('driver_role'); drv = ''; }
    if (drv) a.driverUserId = drv;
    var help = g.rows.filter(function (x) { return x !== r && x.uid; }).map(function (x) { return x.uid; });
    if (help.length || (c && c.helperUserIds && c.helperUserIds.length)) a.helperUserIds = help;
    if (help.length) it.flags.push('two_people');
    if (!g.p.letters) it.flags.push('no_letters');
    var truck = g.rows.some(function (x) { return x.truck; });
    if (!c || c.vehicle || truck) a.vehicle = truck && !(c && known[c.id] && !c.vehicle) ? 'truck' : (c && c.vehicle) || 'delivery';
    // does it sell: a line on the branch's page every night. A truck and a car standing idle do not.
    var sp = pick('s:' + g.p.key), sells = sp === 'yes' ? true : sp === 'no' ? false : c ? c.sells !== false && !idle : !(a.vehicle === 'truck' || idle || !drv);
    if (!c || (c.sells !== false) !== sells) a.sells = sells;
    it.sells = sells; it.sellsKey = 's:' + g.p.key;
    if (!c && r.item && r.item.action === 'ask') { it.action = 'wait'; it.why = 'driver_open'; }
    if (idle) it.flags.push('idle');
    if (r.leave) it.flags.push('driver_on_leave');
    if (!c && sells && !g.rows.some(function (x) { return x.dev; })) it.flags.push('no_device');
    if (it.action === 'wait') { /* its driver is still a question */ }
    else if (!c && !a.locationId) { it.action = 'blocked'; it.why = 'no_branch'; }
    else if (sells && !drv && !(c && c.driverUserId)) { it.action = 'blocked'; it.why = 'no_driver'; }
    if (!drv && !idle && it.action !== 'blocked') it.flags.push('driver_unknown');
    if (c && drv && c.driverUserId !== drv) { it.flags.push('new_driver'); }
    it.after = a; add(it);
  });
  // cars on file the sheet does not name: only reported, unless the person says the car no longer sells
  var movedTo = Object.create(null);
  order.forEach(function (g) { if (g.item.after && g.item.after.driverUserId) movedTo[g.item.after.driverUserId] = g.p.show; });
  cars.forEach(function (c) {
    if (usedCar[c.id] || c.active === false || c.sells === false) return;
    var it = { kind: 'car', key: 'k:' + c.id, id: c.id, row: null, name: c.label, flags: movedTo[c.driverUserId] ? ['driver_moved'] : [], movedTo: movedTo[c.driverUserId] || '', left: true };
    if (pick(it.key) === 'stop') { it.action = 'update'; it.after = { sells: false }; } else { it.action = 'left'; it.canStop = true; }
    add(it);
  });

  // ---- POS devices ----
  var devKey = Object.create(null), devRows = Object.create(null), dOrder = [], usedDev = Object.create(null);
  pos.forEach(function (d) { devKey[baseDigits_(d.posId)] = d; });
  R.forEach(function (r) { if (!r.dev) return; if (!devRows[r.dev]) { devRows[r.dev] = []; dOrder.push(r.dev); } devRows[r.dev].push(r); if (devKey[r.dev]) usedDev[devKey[r.dev].id] = true; });
  dOrder.forEach(function (no) {
    var list = devRows[no], it = { kind: 'pos', key: 'd:' + no, row: list[0].n, name: no, flags: [] }, d = devKey[no], p = pick(it.key);
    if (p === 'skip') { it.action = 'skip'; it.why = 'picked_skip'; add(it); return; }
    if (!d && p && posById[p] && !usedDev[p]) d = posById[p];
    if (!d && p !== 'new') {
      var near = pos.filter(function (x) { var q = baseDigits_(x.posId); return !usedDev[x.id] && baseDist_(no, q) === 1 && (no.length !== q.length || list.some(function (r) { return r.uid === x.assignedUserId; })); });
      if (near.length) { it.action = 'ask'; it.why = 'maybe_same_device'; it.options = near.map(function (x) { return { id: x.id }; }); it.canNew = no.length === 8;
        // the usual slip is one digit too many at the end; else the device its holder already carries
        var fit = near.filter(function (x) { return baseDigits_(x.posId) === no.slice(0, -1); }); if (fit.length !== 1) fit = near.filter(function (x) { return list.some(function (r) { return r.uid === x.assignedUserId; }); });
        it.suggest = near.length === 1 ? near[0].id : fit.length === 1 ? fit[0].id : ''; add(it); return; }
    }
    if (!d && !/^\d{8}$/.test(no)) it.flags.push('odd_device');
    if (d) usedDev[d.id] = true;
    // on two rows: the one at work holds it; two at work is a question
    var who = list.filter(function (r) { return r.uid; }), at = who.filter(function (r) { return !r.leave; }); if (at.length) who = at;
    var hp = pick('h:' + no); if (hp) { var hr = list.filter(function (r) { return String(r.iq || r.n) === hp; }); if (hr.length) who = hr; }
    if (who.length > 1) { it.action = 'ask'; it.why = 'two_holders'; it.askKey = 'h:' + no; it.options = who.map(function (r) { return { value: String(r.iq || r.n), row: r.n, name: r.name }; }); var keep = d && who.filter(function (r) { return r.uid === d.assignedUserId; })[0]; it.suggest = keep ? String(keep.iq || keep.n) : ''; add(it); return; }
    var r = who[0] || list[0], a = { posId: no }, u = r.uid && uById[r.uid];
    if (d && d.posId && baseDigits_(d.posId) !== no) a.posId = d.posId;   // the number on file stands, the sheet's was mistyped
    it.id = d ? d.id : null; it.action = d ? 'update' : 'create'; it.row = r.n;
    // its holder's own row cannot go in (no ID number, say): there is no question left to answer, so it is not one
    if (r.item && r.item.action === 'blocked') { it.action = 'blocked'; it.why = 'holder_blocked'; add(it); return; }
    if (r.item && r.item.action === 'ask' || !r.uid) { it.action = 'wait'; it.why = 'holder_open'; add(it); return; }
    if (u && ['driver', 'branch_worker', 'store_manager'].indexOf(u.role) < 0) { it.action = 'blocked'; it.why = 'holder_role'; add(it); return; }
    a.assignedUserId = r.uid; a.holderName = u ? u.name : r.name; a.holderIqama = r.iq || (u && u.iqamaId) || '';
    var ownCar = r.car ? r.car.ref : u && carOfDriver[u.id] && !usedCar[carOfDriver[u.id].id] ? carOfDriver[u.id].id : '', st = storeOf[loc(r.work) || loc(r.cc)];
    if (r.car && !r.car.ref) { it.action = 'wait'; it.why = 'car_open'; add(it); return; }
    if (ownCar) { a.ownerType = 'car'; a.ownerId = ownCar; }
    else if (d && d.assignedUserId === r.uid) { /* no plate on the row, the same holder: it stays where it is */ }
    else if (r.drives && d) it.flags.push('no_plate');
    else if (st) { a.ownerType = 'store'; a.ownerId = st.id; }
    if (!d && !a.ownerId) { it.action = 'blocked'; it.why = 'no_owner'; add(it); return; }
    if (a.ownerId && !(d && d.ownerId === a.ownerId)) {
      var lc = locById[r.car ? loc(r.cc) : loc(r.work) || loc(r.cc)];
      a.label = (lc ? lc.name : '') + (r.car ? ' / ' + r.car.p.show : ''); if (d) it.flags.push('new_place');
    }
    if (d && d.assignedUserId !== r.uid) it.flags.push('new_holder');
    it.after = a; add(it);
  });
  pos.forEach(function (d) { if (!usedDev[d.id] && d.active !== false && !items.some(function (i) { return i.kind === 'pos' && i.action === 'ask' && (i.options || []).some(function (o) { return o.id === d.id; }); })) add({ kind: 'pos', key: 'k:' + d.id, id: d.id, row: null, name: baseDigits_(d.posId) || d.label, action: 'left', left: true }); });

  // people on file with a field job whom the sheet does not name
  users.forEach(function (u) {
    if (claimed[u.id] || u.active === false || (u.role !== 'driver' && u.role !== 'branch_worker')) return;
    if (items.some(function (i) { return i.kind === 'person' && i.action === 'ask' && i.options.some(function (o) { return o.id === u.id; }); })) return;
    add({ kind: 'person', key: 'k:' + u.id, id: u.id, row: null, name: u.name, role: u.role, action: 'left', left: true });
  });

  // ---- what really changes ----
  var sheetRow = { person: uById, car: carById, pos: posById };
  items.forEach(function (it) {
    if (it.action !== 'update') return;
    var cur = sheetRow[it.kind][it.id], b = {}, a = {}, n = 0;
    Object.keys(it.after || {}).forEach(function (k) { if (k === 'onLeave' ? !!cur.onLeave === !!it.after.onLeave : baseSame_(cur[k], it.after[k])) return; b[k] = baseVal_(cur[k]); a[k] = it.after[k]; n++; });
    it.before = b; it.after = a; if (!n) it.action = 'same';
  });
  var counts = {}; ['person', 'car', 'pos'].forEach(function (k) { counts[k] = {}; }); items.forEach(function (it) { var c = counts[it.kind]; c[it.action] = (c[it.action] || 0) + 1; });
  var brList = Object.keys(branches).map(function (k) { return branches[k]; });
  var sig = hmac_(JSON.stringify([brList.map(function (b) { return [b.key, b.locationId]; }), items.map(function (i) { return [i.key, i.action, i.id || '', i.before || null, i.after || null]; })]), secret_()).slice(0, 32);
  return { ok: true, rows: R.length, items: items, branches: brList, counts: counts, questions: questions, sig: sig, picks: picks };
}
function actionBaseRecordsPlan_(req, user) {
  requireAdmin_(user);
  var p = basePlan_(req); if (p.ok) delete p.picks;
  return p;
}

/** Writes the list that was read. Questions left open are left alone. */
function actionBaseRecordsApply_(req, user) {
  requireAdmin_(user);
  var lock = scriptLock_(); lock.waitLock(30000);
  try {
    freshenExec_();
    var plan = basePlan_(req); if (!plan.ok) return plan;
    if (String(req.sig || '') !== plan.sig) return { ok: false, error: 'plan_changed' };
    var file = String(req.fileName || '').slice(0, 160), now = new Date().toISOString(), refs = Object.create(null), changes = [], failed = [], made = [], names = [];
    var todo = plan.items.filter(function (i) { return i.action === 'create' || i.action === 'update'; });
    if (!todo.length) return { ok: false, error: 'nothing_to_import' };
    function ref(v) { return typeof v === 'string' && v.charAt(0) === '@' ? refs[v.slice(1)] || null : v; }
    function put(it) {
      var sheet = it.kind === 'person' ? SHEETS.USERS : it.kind === 'car' ? SHEETS.CARS : SHEETS.POS, a = {}, lost = false;
      Object.keys(it.after).forEach(function (k) { var v = it.after[k]; a[k] = Array.isArray(v) ? v.map(ref).filter(Boolean) : ref(v); if (v && !a[k] && typeof v === 'string') lost = true; });
      if (lost) return { ok: false, error: 'linked_row_failed' };
      var cur = it.id ? JSON.parse(JSON.stringify(getById_(sheet, it.id))) : null, res, saved;
      if (it.kind === 'person') {
        if (a.iqamaId) { var same = userByIqama_(a.iqamaId); if (same && same.id !== it.id) return { ok: false, error: 'iqama_exists' }; }
        if (cur) { saved = JSON.parse(JSON.stringify(cur)); Object.keys(a).forEach(function (k) { saved[k] = a[k]; }); saved = writeRow(sheet, saved); }
        // no password: nobody signs in with this account until the admin gives one (Reset password)
        else { saved = writeRow(sheet, Object.assign({ id: Utilities.getUuid(), email: '', active: true, language: 'en', languageChosen: false, clusterId: null, phone: null, salt: null, pass: null, mustChangePw: true, inviteStatus: 'accepted', createdAt: now, fromBase: true, code: nextCode_('user') }, a)); names.push(saved.name); }
        res = { ok: true, entity: saved };
      } else {
        res = saveEntity_({ kind: it.kind, id: it.id || null, data: Object.assign(cur ? {} : { active: true }, a), noTranslate: true }, user);
        if (!res.ok) return res;
        saved = getById_(sheet, res.entity.id) || res.entity;
      }
      var before = null, after = {};
      if (cur) before = {};
      Object.keys(a).concat(it.kind === 'car' || it.kind === 'pos' ? ['trail'] : []).forEach(function (k) { if (cur) before[k] = hasOwn_(cur, k) ? cur[k] : null; after[k] = baseVal_(saved[k]); });
      changes.push({ kind: it.kind, id: saved.id, name: it.name, created: !cur, before: before, after: after });
      if (!cur) made.push(saved.id);
      return { ok: true, id: saved.id };
    }
    ['person', 'car', 'pos'].forEach(function (kind) {
      todo.filter(function (i) { return i.kind === kind; }).forEach(function (it) {
        var res; try { res = put(it); } catch (e) { res = { ok: false, error: String((e && e.message) || e).slice(0, 120) }; }
        if (res.ok) refs[it.key] = res.id; else failed.push({ kind: it.kind, row: it.row, key: it.key, name: it.name, error: res.error });
      });
    });
    var batch = writeRow(SHEETS.BASE_BATCHES, { at: now, by: user.id, file: file, rows: plan.rows, picks: Object.assign({}, plan.picks), changes: changes, failed: failed, left: plan.questions });
    logAudit_('base_records_import', user.id, batch.id + ': ' + changes.length + ' (' + made.length + ' new), ' + failed.length + ' refused, ' + plan.questions + ' open' + (file ? ' | ' + file : ''));
    try { fillTranslations_(names); } catch (e) { console.error('base records names', e); }
    return { ok: true, id: batch.id, changed: changes.length, created: made.length, failed: failed, open: plan.questions };
  } finally { try { lock.releaseLock(); } catch (e2) {} }
}

// what stands in the way of undoing an import: a record changed since, or already used
function baseUndoBlocks_(b) {
  var out = [], sheets = { person: SHEETS.USERS, car: SHEETS.CARS, pos: SHEETS.POS }, mine = Object.create(null);
  b.changes.forEach(function (c) { mine[c.id] = c; });
  var entries = readSheet(SHEETS.ENTRIES), hos = readSheet(SHEETS.HANDOFFS), costs = readSheet(SHEETS.COST_LINES), used = Object.create(null), cars = readSheet(SHEETS.CARS), pos = readSheet(SHEETS.POS);
  entries.forEach(function (e) { used[e.sourceId] = 1; used[e.enteredBy] = 1; if (e.directDepositPosId) used[e.directDepositPosId] = 1; });
  hos.forEach(function (h) { used[h.fromUserId] = 1; used[h.toUserId] = 1; if (h.carId) used[h.carId] = 1; });
  costs.forEach(function (l) { if (l.voided) return; used[l.centreId] = 1; if (l.employeeUserId) used[l.employeeUserId] = 1; });
  // a link this import made is not a use of what it made
  function ours(id, k) { var m = mine[id]; return !!m && (m.created || hasOwn_(m.before, k)); }
  cars.forEach(function (c) { if (c.driverUserId && !ours(c.id, 'driverUserId')) used[c.driverUserId] = 1; if (!ours(c.id, 'helperUserIds')) (c.helperUserIds || []).forEach(function (id) { used[id] = 1; }); });
  pos.forEach(function (d) { if (d.ownerId && !ours(d.id, 'ownerId')) used[d.ownerId] = 1; if (d.assignedUserId && !ours(d.id, 'assignedUserId')) used[d.assignedUserId] = 1; });
  b.changes.forEach(function (c) {
    var cur = getById_(sheets[c.kind], c.id), why = '';
    if (!cur) why = 'gone';
    else if (Object.keys(c.after).some(function (k) { return !baseSame_(cur[k], c.after[k]); })) why = 'changed_since';
    else if (c.created && (used[c.id] || cur.lastLoginAt)) why = 'used_since';
    else if (!c.created && c.kind !== 'person') {
      var back = JSON.parse(JSON.stringify(cur)); Object.keys(c.before).forEach(function (k) { back[k] = c.before[k]; });
      why = inFlightError_(c.kind, cur, back) || '';
    }
    if (why) out.push({ kind: c.kind, name: c.name, why: why });
  });
  return out;
}
function actionBaseRecordsUndo_(req, user) {
  requireAdmin_(user);
  var reason = String(req.reason || '').trim().slice(0, 1000);
  if (!reason) return { ok: false, error: 'reason_required' };
  var lock = scriptLock_(); lock.waitLock(30000);
  try {
    freshenExec_();
    var b = getById_(SHEETS.BASE_BATCHES, String(req.id || ''));
    if (!b) return { ok: false, error: 'not_found' };
    if (b.undoneAt) return { ok: false, error: 'already_undone' };
    var later = baseBatches_().some(function (x) { return !x.undoneAt && x.at > b.at; });
    if (later) return { ok: false, error: 'undo_newest_first' };
    var blocks = baseUndoBlocks_(b);
    if (blocks.length) return { ok: false, error: 'undo_blocked', blocks: blocks.slice(0, 40), blocked: blocks.length };
    var sheets = { person: SHEETS.USERS, car: SHEETS.CARS, pos: SHEETS.POS };
    b.changes.slice().reverse().forEach(function (c) {
      if (c.created) { deleteRow_(sheets[c.kind], c.id); return; }
      var cur = JSON.parse(JSON.stringify(getById_(sheets[c.kind], c.id)));
      Object.keys(c.before).forEach(function (k) { if (c.before[k] === null) delete cur[k]; else cur[k] = c.before[k]; });
      writeRow(sheets[c.kind], cur);
    });
    b = JSON.parse(JSON.stringify(b)); b.undoneAt = new Date().toISOString(); b.undoneBy = user.id; b.undoReason = reason; writeRow(SHEETS.BASE_BATCHES, b);
    logAudit_('base_records_undo', user.id, b.id + ': ' + b.changes.length + ' | ' + reason);
    return { ok: true, restored: b.changes.length };
  } finally { try { lock.releaseLock(); } catch (e2) {} }
}
function actionBaseRecordsList_(req, user) {
  requireAdmin_(user);
  return { ok: true, batches: baseBatches_().slice().sort(function (a, b) { return a.at < b.at ? 1 : -1; }).slice(0, 30).map(function (b) {
    return { id: b.id, txNo: b.txNo || '', at: b.at, by: b.by, file: b.file, rows: b.rows, changed: b.changes.length, created: b.changes.filter(function (c) { return c.created; }).length, failed: b.failed || [], left: b.left || 0, undoneAt: b.undoneAt || null, undoneBy: b.undoneBy || null, undoReason: b.undoReason || '' };
  }) };
}
// A car's own dated story: who drove it and at which branch, from which day (saveEntity_ writes it)
function carTrail_(before, after) {
  var t = (before && Array.isArray(before.trail) ? before.trail : []).slice(), today = todayRiyadh_(), same = before && String(before.driverUserId || '') === String(after.driverUserId || '') && String(before.locationId || '') === String(after.locationId || '');
  if (same) return t.length ? t : undefined;
  if (before && !t.length) t.push({ from: '', driverUserId: before.driverUserId || '', locationId: before.locationId || '' });
  var was = t.length && t[t.length - 1].from === today ? t.pop() : null, row = { from: today, driverUserId: after.driverUserId || '', locationId: after.locationId || '' };
  if (was && (was.tid || was.was)) row.was = was; // a transfer under an edit keeps its number
  t.push(row);
  return t.slice(-60);
}
// the same for a POS machine: what it sat on and who carried it
function posTrail_(before, after) {
  var ks = ['ownerType', 'ownerId', 'assignedUserId', 'holderName', 'holderIqama'], pick = function (x, from) { var o = { from: from }; ks.forEach(function (k) { o[k] = x[k] || ''; }); return o; };
  var t = (before && Array.isArray(before.trail) ? before.trail : []).slice(), today = todayRiyadh_();
  if (before && ks.every(function (k) { return String(before[k] || '') === String(after[k] || ''); })) return t.length ? t : undefined;
  if (before && !t.length) t.push(pick(before, ''));
  var was = t.length && t[t.length - 1].from === today ? t.pop() : null, row = pick(after, today);
  if (was && (was.tid || was.was)) row.was = was; // a transfer under an edit keeps its number
  t.push(row);
  return t.slice(-60);
}
// the history as it goes to people who may not see ID numbers: the days and places, without the numbers or the reasons
function trailPlain_(t) { return Array.isArray(t) ? t.map(function (r) { var o = {}; ['from', 'locationId', 'driverUserId', 'ownerType', 'ownerId', 'assignedUserId', 'holderName', 'ref'].forEach(function (k) { if (hasOwn_(r, k)) o[k] = r[k]; }); return o; }) : t; }
// A form or an import that moves a car or a machine: refused where a transfer would be
function trFormError_(kind, rec, after, user) {
  // moving is a transfer, which needs its approval: only the admin may do it from a form or a file
  if (user && user.role !== 'admin' && ['locationId', 'driverUserId', 'ownerType', 'ownerId', 'assignedUserId'].some(function (k) { return TR_KEYS_[kind].indexOf(k) >= 0 && rec[k] && String(rec[k]) !== String(after[k] || ''); })) return { ok: false, error: 'transfer_only' };
  var ks = TR_KEYS_[kind], today = todayRiyadh_(), t = Array.isArray(rec.trail) ? rec.trail : [];
  if (!ks.some(function (k) { return String(rec[k] || '') !== String(after[k] || ''); })) return null;
  if (t.length && t[t.length - 1].from > today) return { ok: false, error: 'transfer_before_last', date: t[t.length - 1].from };
  var place = kind === 'car' ? ['locationId'] : ['ownerType', 'ownerId'];
  if (!place.some(function (k) { return rec[k] && String(rec[k]) !== String(after[k] || ''); })) return null;
  if (kind === 'car' && carStockLeft_(rec.id)) return { ok: false, error: 'car_has_stock' };
  var bad = trDayConflicts_(kind, rec, after, (kind === 'car' ? carTrail_ : posTrail_)(rec, after), readSheet(SHEETS.ENTRIES).filter(function (e) { return !e.voided && e.date >= today; }));
  return bad.length ? { ok: false, error: 'transfer_day_entered', days: bad.slice(0, 20) } : null;
}
// What held on a day (2027-01-02, the owner: cars, drivers and machines move between branches): a past day belongs
// to what was true on that day. The last row is the record itself; a day before the first row reads the first.
function trailAt_(x, date) {
  var t = x && Array.isArray(x.trail) ? x.trail : null;
  if (!t || !t.length || !date) return x;
  for (var i = t.length - 1; i >= 0; i--) if (!t[i].from || t[i].from <= String(date)) return i === t.length - 1 ? x : t[i];
  return t.length === 1 ? x : t[0];
}

// ---------- the transfer (2027-01-02) ----------
// One action moves a car, its driver and its machines together from a date, or one machine alone. Nothing entered is
// touched: every record keeps a dated row, readers ask trailAt_ for the day, and a change that would put an entered
// day somewhere else is refused. dryRun answers with what would change and what stands in the way, written by nobody.
var TR_KEYS_ = { car: ['locationId', 'driverUserId'], pos: ['ownerType', 'ownerId', 'assignedUserId', 'holderName', 'holderIqama'] };
// this row, or one it replaced on the same day, came from that transfer
function trHas_(t, tid) { for (; t; t = t.was) if (t.tid === tid) return true; return false; }
function trSheet_(kind) { return kind === 'car' ? SHEETS.CARS : SHEETS.POS; }
// the trail with the new values from a date on; the same values again correct the date of the last row
function trTrail_(kind, rec, after, from, meta) {
  var ks = TR_KEYS_[kind], row = function (x, d) { var o = { from: d }; ks.forEach(function (k) { o[k] = x[k] || ''; }); return o; };
  var t = (Array.isArray(rec.trail) ? rec.trail : []).slice(), same = ks.every(function (k) { return String(rec[k] || '') === String(after[k] || ''); });
  if (!t.length) t.push(row(rec, ''));
  var last = t[t.length - 1], was = null;
  if (same) { if (t.length < 2 || last.from === from) return null; was = t.pop(); }
  else if (last.from && last.from === from) was = t.pop();
  if (t.length && t[t.length - 1].from && t[t.length - 1].from >= from) return { error: 'transfer_before_last', date: t[t.length - 1].from };
  var n = row(after, from); Object.keys(meta).forEach(function (k) { n[k] = meta[k]; }); if (was) n.was = was;
  // the only row of a car made the same day: it was there from its first day
  if (!t.length) t.push(row(was || rec, ''));
  t.push(n);
  return { trail: t.slice(-60) };
}
// days already entered that the new history would move, or that keep a machine on its old car
function trDayConflicts_(kind, rec, after, trail, entries) {
  var next = {}, bad = Object.create(null); safeOwnKeys_(rec).forEach(function (k) { next[k] = rec[k]; }); TR_KEYS_[kind].forEach(function (k) { next[k] = after[k]; }); next.trail = trail;
  var pos = kind === 'car' ? posById_() : null;
  entries.forEach(function (e) {
    if (kind === 'car') {
      // the car's own days, and the days of a machine that sat on it
      if (e.sourceType === 'pos') { var m = pos[e.sourceId] && trailAt_(pos[e.sourceId], e.date); if (!m || m.ownerType !== 'car' || m.ownerId !== rec.id) return; }
      else if (e.sourceType !== 'car' || e.sourceId !== rec.id) return;
      var a = trailAt_(rec, e.date).locationId, b = trailAt_(next, e.date).locationId;
      if (a !== b && e.locationId !== b) bad[e.date] = e.txNo || '';
    } else {
      var on = e.sourceType === 'pos' ? e.sourceId === rec.id : e.directDepositPosId === rec.id;
      if (!on) return;
      var p = trailAt_(rec, e.date), q = trailAt_(next, e.date);
      if (p.ownerType + p.ownerId !== q.ownerType + q.ownerId && !(e.sourceType !== 'pos' && e.sourceType === q.ownerType && e.sourceId === q.ownerId)) bad[e.date] = e.txNo || '';
    }
  });
  return Object.keys(bad).sort().map(function (d) { return { date: d, txNo: bad[d] }; });
}
// the open cash behind cash_in_flight, by name
function trOpen_(kind, id, entries) {
  var out = [], seen = {};
  entries.forEach(function (e) { if (e.consumedBy || e.sourceType !== kind || e.sourceId !== id) return; var k = e.date + '|' + (e.txNo || ''); if (!seen[k]) { seen[k] = 1; out.push({ what: 'day', date: e.date, txNo: e.txNo || '', locationId: e.locationId }); } });
  if (kind === 'car') readSheet(SHEETS.HANDOFFS).forEach(function (h) { if (h.carId === id && (h.status === 'pending' || h.status === 'disputed' || (h.status === 'confirmed' && !h.consumedBy))) out.push({ what: 'handoff', date: h.handoffDate || (h.createdAt ? riyadhDayOf_(new Date(h.createdAt)) : ''), txNo: h.txNo || '', locationId: h.locationId || null }); });
  return out.slice(0, 20);
}
function trCopy_(x, over) { var o = {}; safeOwnKeys_(x).forEach(function (k) { o[k] = x[k]; }); Object.keys(over || {}).forEach(function (k) { o[k] = over[k]; }); return o; }
// the whole plan: every record that changes, before and after
function trPlan_(req) {
  function no(error, more) { var r = { ok: false, error: error }; Object.keys(more || {}).forEach(function (k) { r[k] = more[k]; }); return r; }
  var kind = req.kind, from = String(req.from || ''), today = todayRiyadh_();
  if (kind !== 'car' && kind !== 'pos') return no('invalid_kind');
  if (!invDateOk_(from)) return no('invalid_date');
  if (from > costDateAdd_(today, 1)) return no('transfer_future');
  var rec = typeof req.id === 'string' ? getById_(trSheet_(kind), req.id) : null;
  if (!rec) return no('not_found');
  var changes = [], notes = [], cars = readSheet(SHEETS.CARS), pos = readSheet(SHEETS.POS);
  // a machine handed to an account drops the name typed for the one before; its history keeps it, so undo brings it back
  function add(k, r, over) { if (k === 'pos' && over.assignedUserId && over.assignedUserId !== r.assignedUserId && r.holderName) { over.holderName = ''; over.holderIqama = ''; } changes.push({ kind: k, rec: r, after: trCopy_(r, over) }); }
  function carOf(id) { return cars.filter(function (c) { return c.id === id; })[0] || null; }
  function machines(c) { return pos.filter(function (p) { return p.active !== false && p.ownerType === 'car' && p.ownerId === c.id; }); }
  function follow(c, drv) { machines(c).forEach(function (p) { if (drv && p.assignedUserId !== drv) add('pos', p, { assignedUserId: drv }); }); }
  if (kind === 'pos') {
    var ot = String(req.ownerType || ''), oid = String(req.ownerId || '');
    if (ot !== 'car' && ot !== 'store') return no('owner_required');
    var ow = oid ? getById_(ot === 'car' ? SHEETS.CARS : SHEETS.STORES, oid) : null;
    if (!ow || ow.active === false) return no('invalid_owner');
    add('pos', rec, { ownerType: ot, ownerId: oid, assignedUserId: req.assignedUserId || (ot === 'car' ? ow.driverUserId : ow.storeManagerUserId) || rec.assignedUserId || '' });
  } else {
    var loc = String(req.locationId || rec.locationId || ''), drv = req.driverUserId == null ? rec.driverUserId || '' : String(req.driverUserId), old = rec.driverUserId || '';
    var L = getById_(SHEETS.LOCATIONS, loc); if (!L) return no('branch_required');
    if (L.active === false) return no('branch_inactive');
    var dest = req.machines || {}, stay = [];
    machines(rec).forEach(function (p) {
      var to = typeof dest[p.id] === 'string' ? dest[p.id] : 'car';
      if (to === 'car') { stay.push(p); return; }
      if (to === 'store') { var st = storeOfLocation_(rec.locationId); if (!st) { changes.push({ error: 'invalid_owner' }); return; } add('pos', p, { ownerType: 'store', ownerId: st.id, assignedUserId: st.storeManagerUserId || p.assignedUserId || '' }); return; }
      var oc = carOf(to); if (oc && oc.id !== rec.id && oc.active !== false) add('pos', p, { ownerType: 'car', ownerId: oc.id, assignedUserId: (req.other === 'swap' && drv && oc.driverUserId === drv ? old : oc.driverUserId) || '' }); // after a swap the other car has this one's driver
      else changes.push({ error: 'invalid_owner' });
    });
    if (changes.some(function (c) { return c.error; })) return no('invalid_owner');
    // the car itself: when its branch or driver changes, or when nothing else was asked and its last move gets another
    // date. Moving a machine alone never touches the car's own history.
    var carMoves = loc !== (rec.locationId || '') || drv !== old, redate = !carMoves && !changes.length;
    if (carMoves || redate) changes.unshift({ kind: 'car', rec: rec, after: trCopy_(rec, { locationId: loc, driverUserId: drv }) });
    if (redate) {
      // what moved with it moves its date with it
      var lastT = (rec.trail || [])[(rec.trail || []).length - 1];
      if (lastT && lastT.tid) cars.filter(function (x) { return x.id !== rec.id; }).map(function (x) { return ['car', x]; }).concat(pos.map(function (x) { return ['pos', x]; })).forEach(function (x) { var l = (x[1].trail || [])[(x[1].trail || []).length - 1]; if (l && l.tid === lastT.tid) changes.push({ kind: x[0], rec: x[1], after: trCopy_(x[1], {}) }); });
    }
    stay.forEach(function (p) { if (drv && p.assignedUserId !== drv) add('pos', p, { assignedUserId: drv }); });
    if (drv && drv !== old) {
      var others = cars.filter(function (c) { return c.id !== rec.id && c.active !== false && c.driverUserId === drv; });
      if (others.length) {
        if (req.other !== 'swap' && req.other !== 'keep') return no('driver_on_other_car', { cars: others.map(function (c) { return { id: c.id, locationId: c.locationId }; }), canSwap: others.length === 1 && !!old });
        if (req.other === 'swap') {
          if (others.length !== 1 || !old) return no('driver_on_other_car', { cars: others.map(function (c) { return { id: c.id, locationId: c.locationId }; }), canSwap: false });
          add('car', others[0], { driverUserId: old }); follow(others[0], old);
        } else notes.push({ k: 'two_cars', userId: drv, n: others.length + 1 });
      }
      if (old && req.other !== 'swap' && !cars.some(function (c) { return c.id !== rec.id && c.active !== false && c.driverUserId === old; })) notes.push({ k: 'no_car', userId: old });
    }
  }
  return { ok: true, from: from, changes: changes, notes: notes, rec: rec };
}
function trRef_(r, no) { return !!r && (r.ref === no || trRef_(r.was, no)); }
function trPublic_(c) { var o = { kind: c.kind, id: c.rec.id, before: {}, after: {} }; TR_KEYS_[c.kind].forEach(function (k) { if (k === 'holderIqama') return; o.before[k] = c.rec[k] || ''; o.after[k] = c.after[k] || ''; }); return o; }
// via: an approved request being carried out (never from the caller: the route passes two arguments)
function actionTransfer_(req, user, via) {
  if (!via) requireAdmin_(user);
  var tid = String(req.clientRef || ''), dry = req.dryRun === true, reason = String(req.reason || '').trim().slice(0, 1000);
  if (!dry) {
    if (!/^[\w-]{8,64}$/.test(tid)) return { ok: false, error: 'invalid_input' };
    // sent twice (a second tap, an answer lost on the way): once is enough
    var done = null, have = 0; readSheet(SHEETS.CARS).concat(readSheet(SHEETS.POS)).forEach(function (x) { (x.trail || []).forEach(function (t) { if (trHas_(t, tid)) { have++; for (var q = t; q; q = q.was) if (q.tid === tid) done = q; } }); });
    // a save cut short half-way is finished by the second press, not called done
    if (done && have >= Number(done.n || have)) return { ok: true, already: true, ref: done.ref || '' };
    if (!reason) return { ok: false, error: 'reason_required' };
  }
  var plan = trPlan_(req); if (!plan.ok) return plan;
  var from = plan.from, entries = readSheet(SHEETS.ENTRIES).filter(function (e) { return !e.voided; }), meta = { tid: tid, at: new Date().toISOString(), by: via ? via.by : user.id, reason: reason }, blocks = [], list = [];
  if (via) ['approvedBy', 'receivedBy'].forEach(function (k) { if (via[k]) meta[k] = via[k]; });
  plan.changes.forEach(function (c) {
    var t = trTrail_(c.kind, c.rec, c.after, from, meta);
    if (!t) return; // nothing to change on this one
    if (t.error) { blocks.push({ error: t.error, kind: c.kind, id: c.rec.id, date: t.date }); return; }
    c.trail = t.trail; list.push(c);
    var bad = trDayConflicts_(c.kind, c.rec, c.after, t.trail, entries);
    if (bad.length) blocks.push({ error: 'transfer_day_entered', kind: c.kind, id: c.rec.id, days: bad.slice(0, 20) });
    var err = validateEntity_(c.kind, c.after); if (err) { blocks.push({ error: err, kind: c.kind, id: c.rec.id }); return; }
    var fl = inFlightError_(c.kind, c.rec, c.after);
    if (fl === 'cash_in_flight') blocks.push({ error: fl, kind: c.kind, id: c.rec.id, open: trOpen_(c.kind, c.rec.id, entries) });
    else if (fl) blocks.push({ error: fl, kind: c.kind, id: c.rec.id, userId: (exec_().holdsCash || {}).userId || null });
    if (c.kind === 'car' && c.after.locationId !== c.rec.locationId) {
      // its machines' own days, and stock loaded on it, sit at the branch it leaves
      posOfCar_(c.rec.id).forEach(function (p) { if (placeBusy_('pos', p.id)) blocks.push({ error: 'cash_in_flight', kind: 'pos', id: p.id, open: trOpen_('pos', p.id, entries) }); });
      if (carStockLeft_(c.rec.id)) blocks.push({ error: 'car_has_stock', kind: 'car', id: c.rec.id });
    }
  });
  if (!list.length && !blocks.length) return { ok: false, error: 'nothing_changed' };
  // what the page confirmed is what is written: any of these records changed since is shown again
  var stamp = plan.changes.map(function (c) { return c.rec.id + ':' + (c.rec.updatedAt || ''); }).sort().join('|');
  var out = { ok: true, from: from, changes: list.map(trPublic_), notes: plan.notes.concat(trNotEntered_(plan, from, entries), trLate_(list, from, entries)), blocks: blocks, stamp: stamp };
  // what was approved is what happens: a car, a driver or a machine changed since needs a new request
  if (via && via.changes && trqSame_(out.changes) !== trqSame_(via.changes)) return { ok: false, error: 'transfer_changed' };
  if (dry) { out.dryRun = true; return out; }
  if (blocks.length) return { ok: false, error: blocks[0].error, blocks: blocks };
  if (!via && req.stamp !== stamp) return { ok: false, error: 'changed_since' };
  // the transfer's own number, the same on every record it moved
  var ref = via ? via.ref : txNext_('TRF', todayRiyadh_().slice(0, 4));
  list.forEach(function (c) { var l = c.trail[c.trail.length - 1]; l.ref = ref; l.n = list.length; });
  list.forEach(function (c) {
    if (c.kind === 'car' && c.after.driverUserId && c.after.locationId) {
      var u = getById_(SHEETS.USERS, c.after.driverUserId);
      // the driver's own record follows, where it names a branch at all
      if (u && u.locationId && u.locationId !== c.after.locationId) { c.trail[c.trail.length - 1].userWas = { id: u.id, locationId: u.locationId }; u.locationId = c.after.locationId; writeRow(SHEETS.USERS, u); }
    }
    c.after.trail = c.trail; writeRow(trSheet_(c.kind), c.after);
  });
  logAudit_('transfer_' + req.kind, user.id, ref + ' ' + from + ' ' + list.map(function (c) { return c.kind + ':' + (c.rec.code || c.rec.id); }).join(',') + ': ' + reason.slice(0, 300));
  out.tid = tid; out.ref = ref; return out;
}
function posOfCar_(id) { return readSheet(SHEETS.POS).filter(function (p) { return p.active !== false && p.ownerType === 'car' && p.ownerId === id; }); }
// cylinders still loaded on a car: asked only where a car was ever loaded
function carStockLeft_(id) {
  if (!readSheet(SHEETS.INV_MOVES).some(function (m) { return !m.voided && m.carId === id; })) return false;
  var car = getById_(SHEETS.CARS, id), t = todayRiyadh_(), r = actionInventoryReport_({ dateFrom: t, dateTo: t, locationId: car.locationId }, { id: 'system', role: 'admin' });
  return !r.ok || (r.cars || []).some(function (c) { return c.carId === id && Math.abs(Number(c.onCar || 0)) > 0.0005; });
}
// a start date in the past: which days already entered go to the new driver, and that the cost of those days follows the car
function trLate_(list, from, entries) {
  var out = [], today = todayRiyadh_(); if (from >= today) return out;
  list.forEach(function (c) {
    var key = c.kind === 'car' ? 'driverUserId' : 'assignedUserId', next = Object.assign({}, c.after, { trail: c.trail }), days = {};
    entries.forEach(function (e) {
      if (e.sourceType !== c.kind || e.sourceId !== c.rec.id || e.date < from) return;
      if (String(trailAt_(c.rec, e.date)[key] || '') !== String(trailAt_(next, e.date)[key] || '')) days[e.date] = 1;
    });
    var l = Object.keys(days).sort(); if (l.length) out.push({ k: 'driver_days', kind: c.kind, id: c.rec.id, userId: c.after[key] || null, days: l.slice(0, 20), n: l.length });
  });
  if (list.some(function (c) { return c.kind === 'car' && c.after.locationId !== c.rec.locationId; })) out.push({ k: 'past_costs', from: from });
  return out;
}
// the days before the transfer this car has not entered yet: they stay with the branch it leaves
function trNotEntered_(plan, from, entries) {
  if (!plan.changes.length || plan.changes[0].kind !== 'car' || plan.changes[0].after.locationId === plan.rec.locationId) return [];
  var out = [], start = branchDayFrom_(), d = costDateAdd_(from, -1), today = todayRiyadh_(), car = plan.rec, made = car.createdAt ? riyadhDayOf_(new Date(car.createdAt)) : '';
  for (var i = 0; i < 7 && start && d >= start && d >= made; i++, d = costDateAdd_(d, -1)) if (d < today && !entries.some(function (e) { return e.date === d && e.sourceType === 'car' && e.sourceId === car.id; })) out.push({ k: 'not_entered', date: d, locationId: trailAt_(car, d).locationId });
  return out;
}
// Undo: the last transfer of every record it touched, while no day since would have to move
function actionUndoTransfer_(req, user) {
  requireAdmin_(user);
  var tid = String(req.tid || ''), reason = String(req.reason || '').trim().slice(0, 1000), hit = [], err = null;
  if (!tid) return { ok: false, error: 'not_found' };
  if (!reason) return { ok: false, error: 'reason_required' };
  ['car', 'pos'].forEach(function (k) { readSheet(trSheet_(k)).forEach(function (x) { var t = x.trail || [], at = -1; t.forEach(function (r, i) { if (trHas_(r, tid)) at = i; }); if (at < 0) return; hit.push({ kind: k, rec: x }); if (at !== t.length - 1 || t[at].tid !== tid) err = 'transfer_later'; }); });
  if (!hit.length) return { ok: false, error: 'not_found' };
  if (err) return { ok: false, error: err };
  var undoRef = hit[0].rec.trail[hit[0].rec.trail.length - 1].ref || '';
  var entries = readSheet(SHEETS.ENTRIES).filter(function (e) { return !e.voided; }), blocks = [];
  hit.forEach(function (h) {
    var t = h.rec.trail.slice(), last = t.pop(); if (last.was) t.push(last.was);
    var b = t[t.length - 1], over = {}; TR_KEYS_[h.kind].forEach(function (k) { over[k] = b[k] || ''; });
    h.userWas = last.userWas; h.after = trCopy_(h.rec, over); h.trail = t;
    var bad = trDayConflicts_(h.kind, h.rec, h.after, t, entries); if (bad.length) blocks.push({ error: 'transfer_day_entered', kind: h.kind, id: h.rec.id, days: bad.slice(0, 20) });
    var e1 = validateEntity_(h.kind, h.after) || inFlightError_(h.kind, h.rec, h.after); if (e1) blocks.push({ error: e1, kind: h.kind, id: h.rec.id, open: trOpen_(h.kind, h.rec.id, entries) });
    // its driver was given another car since: putting him back would leave him on both
    if (h.kind === 'car' && h.after.driverUserId && h.after.driverUserId !== h.rec.driverUserId) readSheet(SHEETS.CARS).forEach(function (x) {
      var l = (x.trail || [])[(x.trail || []).length - 1];
      if (x.id !== h.rec.id && x.active !== false && x.driverUserId === h.after.driverUserId && l && String(l.at || '') > String(last.at || '') && !hit.some(function (y) { return y.rec.id === x.id; })) blocks.push({ error: 'driver_on_other_car', kind: 'car', id: x.id, userId: h.after.driverUserId });
    });
    if (h.kind === 'car' && h.after.locationId !== h.rec.locationId) posOfCar_(h.rec.id).forEach(function (p) { if (placeBusy_('pos', p.id)) blocks.push({ error: 'cash_in_flight', kind: 'pos', id: p.id, open: trOpen_('pos', p.id, entries) }); });
    if (h.kind === 'car' && h.after.locationId !== h.rec.locationId) { var L = getById_(SHEETS.LOCATIONS, h.after.locationId); if (!L || L.active === false) blocks.push({ error: 'branch_inactive', kind: 'car', id: h.rec.id }); if (carStockLeft_(h.rec.id)) blocks.push({ error: 'car_has_stock', kind: 'car', id: h.rec.id }); }
  });
  if (blocks.length) return { ok: false, error: blocks[0].error, blocks: blocks };
  hit.forEach(function (h) {
    if (h.userWas) { var u = getById_(SHEETS.USERS, h.userWas.id); if (u && u.locationId === h.rec.locationId) { u.locationId = h.userWas.locationId; writeRow(SHEETS.USERS, u); } }
    h.after.trail = h.trail; writeRow(trSheet_(h.kind), h.after);
  });
  logAudit_('transfer_undo', user.id, (undoRef || tid) + ' ' + hit.map(function (h) { return h.kind + ':' + (h.rec.code || h.rec.id); }).join(',') + ': ' + reason.slice(0, 300));
  return { ok: true, n: hit.length };
}

// ---------- asking for a transfer, its approval and its receipt (2027-01-02, the owner) ----------
// An area manager (his own branches) or a person with the edit right asks; the operations manager or the deputy
// approves; each branch that receives something from another branch confirms it arrived and on which day. Nothing
// moves before the last step, where every check of a transfer runs again. The admin may take any step, and his own
// transfer needs none.
var TRQ_OPEN_ = { pending_approval: 1, pending_receipt: 1 };
// in the way only until the old branch hands its cash over or unloads the car: named when asking, refused on arrival
var TRQ_LATER_ = { cash_in_flight: 1, car_has_stock: 1, person_holds_cash: 1 };
function trqSame_(l) { return JSON.stringify((l || []).map(function (c) { return [c.kind, c.id, TR_KEYS_[c.kind].map(function (k) { return [(c.before || {})[k] || '', (c.after || {})[k] || '']; })]; }).sort(function (a, b) { return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0; })); }
function trqPlace_(kind, v) {
  if (kind === 'car') return v.locationId || '';
  var o = v.ownerId ? getById_(v.ownerType === 'car' ? SHEETS.CARS : SHEETS.STORES, v.ownerId) : null;
  return o ? o.locationId || '' : '';
}
// the branches a list of changes leaves and the ones that receive something from another branch
function trqBranches_(changes) {
  var from = {}, to = {}, cars = readSheet(SHEETS.CARS), carAfter = {};
  changes.forEach(function (c) { if (c.kind === 'car') carAfter[c.id] = c.after.locationId; });
  changes.forEach(function (c) {
    var a = trqPlace_(c.kind, c.before), b = c.kind === 'pos' && c.after.ownerType === 'car' && carAfter[c.after.ownerId] ? carAfter[c.after.ownerId] : trqPlace_(c.kind, c.after);
    if (a) from[a] = 1; if (b && b !== a) to[b] = 1;
    // a driver who comes from another branch arrives too
    if (c.kind === 'car' && c.after.driverUserId && c.after.driverUserId !== c.before.driverUserId) {
      var was = cars.filter(function (x) { return x.active !== false && x.driverUserId === c.after.driverUserId; })[0], u = was ? null : getById_(SHEETS.USERS, c.after.driverUserId), home = was ? was.locationId : u && u.locationId;
      if (home && home !== b) { to[b] = 1; from[home] = 1; }
    }
  });
  return { from: Object.keys(from), to: Object.keys(to) };
}
function trqManagers_(loc) {
  var s = storeOfLocation_(loc), u = s && s.storeManagerUserId ? getById_(SHEETS.USERS, s.storeManagerUserId) : null;
  return { branch: u && u.active !== false && u.role === 'store_manager' ? u.id : null, area: countAreaManager_(loc) };
}
function trqApprover_(user) { return user.role === 'operations_manager' || user.role === 'deputy_operations_manager'; }
// the branches of a request this person may confirm now
function trqMine_(q, user) {
  if (q.status !== 'pending_receipt') return [];
  return (q.receipts || []).filter(function (r) {
    if (r.at) return false; if (user.role === 'admin') return true;
    var m = trqManagers_(r.locationId); if (user.id !== m.branch && user.id !== m.area) return false;
    if (q.approvedBy === user.id) return false;
    // the one who asked confirms only where the branch has no manager of its own; the approval was someone else's
    return q.requestedBy !== user.id || !m.branch;
  }).map(function (r) { return r.locationId; });
}
function trqCan_(q, user) {
  var open = hasOwn_(TRQ_OPEN_, q.status), adm = user.role === 'admin', ap = q.status === 'pending_approval' && (adm || (trqApprover_(user) && q.requestedBy !== user.id)), mine = trqMine_(q, user);
  return { approve: ap, receive: mine, reject: ap || mine.length > 0, cancel: open && (adm || q.requestedBy === user.id) };
}
function trqRun_(q, user, date, dry) {
  var p = {}; ['kind', 'id', 'locationId', 'driverUserId', 'other', 'machines', 'ownerType', 'ownerId', 'assignedUserId'].forEach(function (k) { if (q.ask[k] != null) p[k] = q.ask[k]; });
  p.from = date; p.clientRef = q.tid; p.reason = q.reason; if (dry) p.dryRun = true;
  return actionTransfer_(p, user, { ref: q.txNo, by: q.requestedBy, approvedBy: q.approvedBy, receivedBy: (q.receipts || []).map(function (r) { return r.by; }).filter(Boolean).join(','), changes: q.changes });
}
function trqRequest_(req, user) {
  var kind = req.kind, rec = (kind === 'car' || kind === 'pos') && typeof req.id === 'string' ? getById_(trSheet_(kind), req.id) : null;
  if (!rec) return { ok: false, error: 'not_found' };
  var mine = user.role === 'cluster_manager' ? invBranches_(user) : null;
  if (user.role === 'cluster_manager' ? mine.indexOf(trqPlace_(kind, rec)) < 0 : !can_(user, 'md_edit')) return { ok: false, error: 'forbidden' };
  var dry = dryRun_(req), tid = String(req.clientRef || ''), reason = String(req.reason || '').trim().slice(0, 1000), all = readSheet(SHEETS.TRANSFER_REQS);
  if (!dry) {
    if (!/^[\w-]{8,64}$/.test(tid)) return { ok: false, error: 'invalid_input' };
    var had = all.filter(function (q) { return q.tid === tid; })[0]; if (had) return { ok: true, already: true, requested: true, ref: had.txNo, id: had.id };
    if (!reason) return { ok: false, error: 'reason_required' };
  }
  var ask = {}; ['kind', 'id', 'from', 'locationId', 'driverUserId', 'other', 'ownerType', 'ownerId', 'assignedUserId'].forEach(function (k) { if (typeof req[k] === 'string') ask[k] = req[k]; });
  ask.machines = {}; safeOwnKeys_(req.machines || {}).forEach(function (k) { if (typeof req.machines[k] === 'string') ask.machines[k] = req.machines[k]; });
  var out = actionTransfer_(Object.assign({}, ask, { dryRun: true }), user, {}); if (!out.ok) return out;
  out.later = out.blocks.filter(function (b) { return hasOwn_(TRQ_LATER_, b.error); }); out.blocks = out.blocks.filter(function (b) { return !hasOwn_(TRQ_LATER_, b.error); });
  out.changes.forEach(function (c) { all.forEach(function (q) { if (hasOwn_(TRQ_OPEN_, q.status) && q.changes.some(function (x) { return x.id === c.id; }) && !out.blocks.some(function (b) { return b.error === 'transfer_open'; })) out.blocks.push({ error: 'transfer_open', kind: c.kind, id: c.id, ref: q.txNo }); }); });
  var br = trqBranches_(out.changes); out.approval = true; out.to = br.to;
  if (dry) return out;
  if (out.blocks.length) return { ok: false, error: out.blocks[0].error, blocks: out.blocks };
  if (req.stamp !== out.stamp) return { ok: false, error: 'changed_since' };
  var at = new Date().toISOString();
  var q = writeRow(SHEETS.TRANSFER_REQS, { txNo: txNext_('TRF', todayRiyadh_().slice(0, 4)), tid: tid, kind: kind, recordId: rec.id, ask: ask, from: out.from, changes: out.changes, fromBranches: br.from, toBranches: br.to,
    receipts: br.to.map(function (l) { return { locationId: l }; }), reason: reason, status: 'pending_approval', requestedBy: user.id, requestedAt: at, createdAt: at, history: [{ step: 'requested', by: user.id, at: at }] });
  logAudit_('transfer_request', user.id, q.txNo + ' ' + out.from + ' ' + out.changes.map(function (c) { return c.kind + ':' + c.id; }).join(',') + ': ' + reason.slice(0, 300));
  return { ok: true, requested: true, ref: q.txNo, id: q.id, from: out.from, changes: out.changes };
}
function trqSees_(q, user, mine) {
  return isCompanyWide_(user.role) || can_(user, 'md_view') || q.requestedBy === user.id || (q.fromBranches || []).concat(q.toBranches || []).some(function (l) { return mine.indexOf(l) >= 0; });
}
function actionListTransferRequests_(req, user) {
  if (['cluster_manager', 'store_manager'].indexOf(user.role) < 0 && !isCompanyWide_(user.role) && !can_(user, 'md_view')) return { ok: false, error: 'forbidden' };
  var mine = invBranches_(user) || [];
  var rows = readSheet(SHEETS.TRANSFER_REQS).filter(function (q) { return trqSees_(q, user, mine); }).map(function (q) {
    var o = {}; ['id', 'txNo', 'kind', 'recordId', 'from', 'movedFrom', 'changes', 'fromBranches', 'toBranches', 'receipts', 'reason', 'status', 'requestedBy', 'requestedAt', 'approvedBy', 'approvedAt', 'closedBy', 'closedAt', 'closeReason'].forEach(function (k) { if (q[k] != null) o[k] = q[k]; });
    o.can = trqCan_(q, user); return o;
  }).sort(function (a, b) { var x = hasOwn_(TRQ_OPEN_, a.status) ? 0 : 1, y = hasOwn_(TRQ_OPEN_, b.status) ? 0 : 1; return x - y || String(b.requestedAt).localeCompare(String(a.requestedAt)); });
  return { ok: true, rows: rows.slice(0, 300) };
}
function actionTransferDecide_(req, user) {
  var q0 = typeof req.id === 'string' ? getById_(SHEETS.TRANSFER_REQS, req.id) : null, d = String(req.decision || ''), dry = dryRun_(req), reason = String(req.reason || '').trim().slice(0, 1000);
  if (['approve', 'reject', 'receive', 'cancel'].indexOf(d) < 0) return { ok: false, error: 'invalid_input' };
  if (!q0) return { ok: false, error: 'not_found' };
  if (!hasOwn_(TRQ_OPEN_, q0.status)) return { ok: false, error: 'transfer_closed', status: q0.status };
  var q = JSON.parse(JSON.stringify(q0)), can = trqCan_(q, user), at = new Date().toISOString(), today = todayRiyadh_();
  if (d === 'receive' ? !can.receive.length : !can[d]) return { ok: false, error: q.requestedBy === user.id && d !== 'cancel' ? 'conflict_of_interest' : 'forbidden' };
  function close(status) { q.status = status; q.closedBy = user.id; q.closedAt = at; q.closeReason = reason; }
  if (d === 'reject' || d === 'cancel') {
    if (!reason) return { ok: false, error: 'reason_required' };
    close(d === 'reject' ? 'rejected' : 'cancelled'); q.history.push({ step: q.status, by: user.id, at: at, reason: reason }); writeRow(SHEETS.TRANSFER_REQS, q);
    logAudit_('transfer_' + d, user.id, q.txNo + ': ' + reason.slice(0, 300)); return { ok: true, status: q.status };
  }
  var date = q.from, last = true, r;
  if (d === 'receive') {
    date = String(req.date || '');
    if (!invDateOk_(date) || date < q.from) return { ok: false, error: 'transfer_date_early', date: q.from };
    if (date > costDateAdd_(today, 1)) return { ok: false, error: 'transfer_future' };
    q.receipts.forEach(function (x) { if (can.receive.indexOf(x.locationId) >= 0) { x.by = user.id; x.at = at; x.date = date; } });
    last = q.receipts.every(function (x) { return x.at; });
    q.receipts.forEach(function (x) { if (x.date && x.date > date) date = x.date; });
  } else { q.approvedBy = user.id; q.approvedAt = at; last = !q.receipts.length; }
  // the plan as it stands now: on approval what only the old branch can clear does not stop it, on the last step everything does
  r = trqRun_(q, user, date, true); if (!r.ok) return r;
  var stop = r.blocks.filter(function (b) { return last || !hasOwn_(TRQ_LATER_, b.error); });
  // an approval is not about the day: a later arrival day settles a day entered meanwhile
  if (d === 'approve' && !last) stop = stop.filter(function (b) { return b.error !== 'transfer_day_entered'; });
  if (dry) return { ok: true, dryRun: true, from: date, blocks: stop, notes: r.notes, changes: r.changes, last: last };
  if (stop.length) return { ok: false, error: stop[0].error, blocks: stop };
  q.history.push({ step: d === 'approve' ? 'approved' : 'received', by: user.id, at: at, date: d === 'receive' ? req.date : null, branches: d === 'receive' ? can.receive : null });
  if (last) { r = trqRun_(q, user, date, false); if (!r.ok) return r; q.status = 'done'; q.movedFrom = date; q.closedBy = user.id; q.closedAt = at; }
  else if (d === 'approve') q.status = 'pending_receipt';
  writeRow(SHEETS.TRANSFER_REQS, q);
  logAudit_('transfer_' + d, user.id, q.txNo + (d === 'receive' ? ' ' + req.date + ' ' + can.receive.join(',') : ''));
  return { ok: true, status: q.status, ref: q.txNo, from: date };
}
// the to-do lines: one a request
function trqPending_(user, add) {
  if (['admin', 'operations_manager', 'deputy_operations_manager', 'cluster_manager', 'store_manager'].indexOf(user.role) < 0 && !can_(user, 'md_edit')) return;
  var n = 0, old = new Date(Date.now() - 3 * 864e5).toISOString();
  readSheet(SHEETS.TRANSFER_REQS).forEach(function (q) {
    if (n >= 20) return; var c = trqCan_(q, user), k = c.approve ? 'transfer_approve' : c.receive.length ? 'transfer_receive' : q.status === 'rejected' && q.requestedBy === user.id && q.closedAt > old ? 'transfer_rejected' : null;
    if (k) { n++; add(k, { count: 1, amount: 0, refId: q.id, ref: q.txNo, locationId: (c.receive[0] || (q.toBranches || [])[0] || (q.fromBranches || [])[0]) || null, since: k === 'transfer_receive' ? q.approvedAt : k === 'transfer_rejected' ? q.closedAt : q.requestedAt }); }
  });
}
