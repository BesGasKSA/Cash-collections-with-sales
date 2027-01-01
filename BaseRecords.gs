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
      Object.keys(a).concat(it.kind === 'car' ? ['trail'] : []).forEach(function (k) { if (cur) before[k] = hasOwn_(cur, k) ? cur[k] : null; after[k] = baseVal_(saved[k]); });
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
    return { id: b.id, at: b.at, by: b.by, file: b.file, rows: b.rows, changed: b.changes.length, created: b.changes.filter(function (c) { return c.created; }).length, failed: b.failed || [], left: b.left || 0, undoneAt: b.undoneAt || null, undoneBy: b.undoneBy || null, undoReason: b.undoReason || '' };
  }) };
}
// A car's own dated story: who drove it and at which branch, from which day (saveEntity_ writes it)
function carTrail_(before, after) {
  var t = (before && Array.isArray(before.trail) ? before.trail : []).slice(), today = todayRiyadh_(), same = before && String(before.driverUserId || '') === String(after.driverUserId || '') && String(before.locationId || '') === String(after.locationId || '');
  if (same) return t.length ? t : undefined;
  if (before && !t.length) t.push({ from: '', driverUserId: before.driverUserId || '', locationId: before.locationId || '' });
  if (t.length && t[t.length - 1].from === today) t.pop();
  t.push({ from: today, driverUserId: after.driverUserId || '', locationId: after.locationId || '' });
  return t.slice(-60);
}
