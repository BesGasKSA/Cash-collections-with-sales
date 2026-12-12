/**
 * Serves the real index.html AND answers its API calls using the real
 * Code.gs/Admin.gs/Collection.gs logic (via stub-harness.js) on one origin,
 * so the actual browser UI can be driven end-to-end with no live Google
 * deployment. Seeds one ready-to-use scenario and prints the temp passwords
 * needed to sign in as each seeded person. Not part of the shipped system —
 * a local testing aid only. Run: node tests/mock-backend-server.js [port]
 */
var http = require('http');
var fs = require('fs');
var path = require('path');
var harness = require('./stub-harness');

var PORT = Number(process.argv[2] || 8904);
var ctx = harness.buildContext();
var SHEETS = ctx.SHEETS;

function call(payload) {
  try { return ctx.route_(payload); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

function bootstrapAdmin(email, plainPw) {
  var salt = ctx.randomSalt_();
  var pass = ctx.hashPw_(plainPw, salt);
  var admin = { id: ctx.Utilities.getUuid(), name: 'Admin', email: email, role: 'admin', active: true, language: 'ar', salt: salt, pass: pass, mustChangePw: false };
  ctx.writeRow(SHEETS.USERS, admin);
  return admin;
}

// Invitations carry a single-use link, not a password: accept it once with
// a fixed demo password and print that.
var DEMO_PW = 'Welcome#1';
function lastInviteFor(email) {
  var log = ctx._debug.mailLog;
  for (var i = log.length - 1; i >= 0; i--) {
    if (log[i].to === email) {
      var m = /[?&]invite=([A-Za-z0-9]+)/.exec(log[i].body);
      if (m) { ctx.route_({ action: 'acceptInvite', inviteToken: m[1], password: DEMO_PW }); return DEMO_PW; }
    }
  }
  return null;
}

console.log('Seeding scenario...');
// Stand-in for CustomerSeed.js, which on the live system exists only in the
// Apps Script project. Made-up names: this repo is public.
ctx.CUSTOMER_SEED_ = ['مطعم الواحة التجريبي - العليا', 'مخبز الفجر التجريبي', 'شركة الضيافة التجريبية - النسيم', 'شركة الضيافة التجريبية - السليمانية',
  'مؤسسة البناء التجريبية', 'كافيه المساء التجريبي', 'مطعم البحر التجريبي - جدة', 'شركة التموين التجريبية', 'مطبخ الأسرة التجريبي',
  'مطعم السنبلة التجريبي', 'حلويات الندى التجريبية', 'مؤسسة البناء التجريبية'];
var admin = bootstrapAdmin('admin@bestgas.sa', 'Bootstrap#1');
var adminLogin = call({ action: 'login', email: 'admin@bestgas.sa', password: 'Bootstrap#1' });
var adminTok = adminLogin.token;

var sara = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Sara (Cluster Manager)', email: 'sara@bestgas.sa', role: 'cluster_manager' } }).user;
var musa = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Musa (Collector)', email: 'musa@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var ali = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ali (Store Manager)', email: 'ali@bestgas.sa', role: 'store_manager' } }).user;
var hassan = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Hassan (Driver)', email: 'hassan@bestgas.sa', role: 'driver' } }).user;
var nasser = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Nasser (Deputy)', email: 'deputy@bestgas.sa', role: 'deputy_operations_manager' } }).user;

// collectors belong to branches: an area names only its manager
var cluster = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'Central', clusterManagerUserId: sara.id } }).entity;
var location = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: 'Riyadh', name: 'Malaz', clusterId: cluster.id, collectorUserId: musa.id } }).entity;
var store = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: location.id, name: 'Malaz Branch', storeManagerUserId: ali.id } }).entity;
var car = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: location.id, label: 'Truck-1', driverUserId: hassan.id } }).entity;
call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'car', ownerId: car.id, label: 'POS-1', assignedUserId: hassan.id } });

// ---- Larger multi-area-manager scenario, for exercising the bulk-upload
// feature across several clusters/locations at once, each location carrying
// all three source types (store + car + pos). ----
var muzafer = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Muzafer (Area Manager)', email: 'muzafer@bestgas.sa', role: 'cluster_manager' } }).user;
var muntasir = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Muntasir (Area Manager)', email: 'muntasir@bestgas.sa', role: 'cluster_manager' } }).user;
var ahmed = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Ahmed (Deputy)', email: 'ahmed@bestgas.sa', role: 'deputy_operations_manager' } }).user;
var mazen = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Mazen (Collector)', email: 'mazen@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;

var northArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'North Area', clusterManagerUserId: muzafer.id } }).entity;
// the North is served by two collectors, branch by branch
var khalid = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Khalid (Collector)', email: 'khalid@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
// one person, one area: the South gets its own collector
var rami = call({ action: 'adminCreateUser', token: adminTok, data: { name: 'Rami (Collector)', email: 'rami@bestgas.sa', role: 'collector', phone: '0550000000' } }).user;
var southArea = call({ action: 'adminSaveEntity', token: adminTok, kind: 'cluster', data: { name: 'South Area', clusterManagerUserId: muntasir.id } }).entity;

// city, location name, clusterId, collector — one store + one car + one pos per location
var multiLocations = [
  ['Riyadh', 'Olaya', northArea.id, mazen.id],
  ['Riyadh', 'Naseem', northArea.id, mazen.id],
  ['Riyadh', 'Sulaimaniyah', northArea.id, khalid.id],
  ['Jeddah', 'Rawdah', southArea.id, rami.id],
  ['Jeddah', 'Salamah', southArea.id, rami.id],
  ['Jeddah', 'Hamra', southArea.id, rami.id]
];
var branchStore = {};
// map positions and zones, so the branch map has something to show and to
// suggest from; Sulaimaniyah is left without a zone on purpose
var zoneNorth = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'Riyadh', name: 'شمال الرياض' } }).entity;
var zoneEast = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'Riyadh', name: 'شرق الرياض' } }).entity;
var zoneJeddah = call({ action: 'adminSaveEntity', token: adminTok, kind: 'zone', data: { city: 'Jeddah', name: 'وسط جدة' } }).entity;
var GEO = { Olaya: [24.6950, 46.6850, zoneNorth.id], Naseem: [24.7420, 46.8130, zoneEast.id], Sulaimaniyah: [24.7030, 46.7020, null],
  Rawdah: [21.5610, 39.1500, zoneJeddah.id], Salamah: [21.5920, 39.1480, zoneJeddah.id], Hamra: [21.5230, 39.1590, zoneJeddah.id] };
multiLocations.forEach(function (row) {
  var city = row[0], name = row[1], clusterId = row[2];
  var g = GEO[name] || [];
  var loc = call({ action: 'adminSaveEntity', token: adminTok, kind: 'location', data: { city: city, name: name, clusterId: clusterId, collectorUserId: row[3], lat: g[0], lng: g[1], zoneId: g[2] || '' } }).entity;
  // every link needs its person now, so each branch gets a manager and a driver
  var slug = name.toLowerCase();
  var bm = call({ action: 'adminCreateUser', token: adminTok, data: { name: name + ' Branch Manager', email: slug + '.bm@bestgas.sa', role: 'store_manager' } }).user;
  var dr = call({ action: 'adminCreateUser', token: adminTok, data: { name: name + ' Driver', email: slug + '.driver@bestgas.sa', role: 'driver' } }).user;
  branchStore[name] = call({ action: 'adminSaveEntity', token: adminTok, kind: 'store', data: { locationId: loc.id, name: name + ' Branch', storeManagerUserId: bm.id } }).entity;
  var mCar = call({ action: 'adminSaveEntity', token: adminTok, kind: 'car', data: { locationId: loc.id, label: name + ' Truck', driverUserId: dr.id } }).entity;
  call({ action: 'adminSaveEntity', token: adminTok, kind: 'pos', data: { ownerType: 'car', ownerId: mCar.id, label: name + ' POS', assignedUserId: dr.id } });
});

// Products — one goods line and one services line, so the area-bulk
// product-level upload (product/qty/unitPrice/paymentMethod per row) has
// something real to resolve against; without these the CSV template and
// every row would fail product lookup.
var cylinderProduct = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'LPG Cylinder 12kg', type: 'goods', active: true } }).entity;
var deliveryProduct = call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: 'Delivery Fee', type: 'services', active: true } }).entity;
// LPG Task 1b: sales items shaped like the live ones (plain goods, the branch's
// counts typed on the sales items standing for full and empty iron), so the
// Inventory screen's one-time "Set up inventory items" has a proposal to show.
// The setup is left unapplied on purpose; sign in as admin and run it.
var lpgSeed = [['استبدال غاز', 37], ['أسطوانة حديد فارغ', 186], ['أستبدال فايبر', 37], ['منظم ضغط عالي', 45], ['توصيل', 5]].map(function (x) {
  return call({ action: 'adminSaveEntity', token: adminTok, kind: 'product', data: { name: x[0], type: 'goods', unitPrice: x[1], active: true } }).entity;
});
var olayaLoc = branchStore.Olaya ? branchStore.Olaya.locationId : null;
if (olayaLoc) {
  call({ action: 'addInventoryMove', token: adminTok, locationId: olayaLoc, productId: lpgSeed[0].id, kind: 'opening', qty: 120, date: '2026-09-01' });
  call({ action: 'addInventoryMove', token: adminTok, locationId: olayaLoc, productId: lpgSeed[1].id, kind: 'opening', qty: 40, date: '2026-09-01' });
  // a day of 30 exchanges and 2 body sales, so the setup's before/after shows the empties coming back
  call({ action: 'importDailyEntries', token: adminTok, rows: [
    { date: '2026-09-02', sourceType: 'store', sourceId: branchStore.Olaya.id, submissionId: 'seed-lpg-1', productId: lpgSeed[0].id, qty: 30, unitPrice: 37, cashSales: 1110 },
    { date: '2026-09-02', sourceType: 'store', sourceId: branchStore.Olaya.id, submissionId: 'seed-lpg-1', productId: lpgSeed[1].id, qty: 2, unitPrice: 186, cashSales: 372 }] });
}

// Area-manager bulk upload is off by default (see CLAUDE.md) — enabled here
// so the seeded scenario is immediately usable for testing that path too.
call({ action: 'adminSetConfig', token: adminTok, data: { areaManagerBulkUploadEnabled: true } });
// the live deploy's warm-up ping numbers every transaction once; the mock has no ping
if (typeof ctx.txNumbersBackfill_ === 'function') { ctx.resetExecMemo_(); ctx.txNumbersBackfill_(); ctx.resetExecMemo_(); }

console.log('\nSeeded. Sign in at http://localhost:' + PORT + '/ with API URL http://localhost:' + PORT + '/api\n');
console.log('admin@bestgas.sa         / Bootstrap#1               (mustChangePw: no)');
console.log('sara@bestgas.sa (cluster manager)  / temp: ' + lastInviteFor('sara@bestgas.sa'));
console.log('musa@bestgas.sa (collector)        / temp: ' + lastInviteFor('musa@bestgas.sa'));
console.log('ali@bestgas.sa  (store manager)    / temp: ' + lastInviteFor('ali@bestgas.sa'));
console.log('hassan@bestgas.sa (driver)         / temp: ' + lastInviteFor('hassan@bestgas.sa'));
console.log('deputy@bestgas.sa (deputy ops mgr) / temp: ' + lastInviteFor('deputy@bestgas.sa') + '  (area-manager bulk upload is ON)');
console.log('');
console.log('-- multi-area-manager scenario (North Area / South Area, 3 locations each) --');
console.log('muzafer@bestgas.sa (area mgr, North) / temp: ' + lastInviteFor('muzafer@bestgas.sa'));
console.log('muntasir@bestgas.sa (area mgr, South) / temp: ' + lastInviteFor('muntasir@bestgas.sa'));
console.log('ahmed@bestgas.sa (deputy ops mgr)     / temp: ' + lastInviteFor('ahmed@bestgas.sa'));
console.log('mazen@bestgas.sa (collector, North)  / temp: ' + lastInviteFor('mazen@bestgas.sa'));
console.log('rami@bestgas.sa (collector, South)   / temp: ' + lastInviteFor('rami@bestgas.sa'));
console.log('khalid@bestgas.sa (collector, North: Sulaimaniyah) / temp: ' + lastInviteFor('khalid@bestgas.sa'));
console.log('  (mazen collects Olaya + Naseem; khalid collects Sulaimaniyah)');
console.log('');

// Each North branch hands today's cash to Muzafer, who confirms it — so his
// card has a ready amount per branch, going to two different collectors.
var muzaferTok = call({ action: 'login', email: 'muzafer@bestgas.sa', password: DEMO_PW }).token;
[['Olaya', 1850], ['Naseem', 2400], ['Sulaimaniyah', 1320]].forEach(function (d) {
  var slug = d[0].toLowerCase() + '.bm@bestgas.sa';
  lastInviteFor(slug);
  var bmTok = call({ action: 'login', email: slug, password: DEMO_PW }).token;
  call({ action: 'createDailyEntry', token: bmTok, date: ctx.todayRiyadh_(), sourceType: 'store', sourceId: branchStore[d[0]].id, cashSales: d[1] });
  var h = call({ action: 'createHandoff', token: bmTok, kind: 'location_to_cluster', locationId: branchStore[d[0]].locationId });
  if (h.ok) call({ action: 'confirmHandoff', token: muzaferTok, id: h.handoff.id });
  else console.log('seed handover failed for ' + d[0] + ': ' + h.error);
});
console.log('North branch days handed to Muzafer: Olaya 1,850 / Naseem 2,400 / Sulaimaniyah 1,320');
console.log('');

var ROOT = path.join(__dirname, '..');
var MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

http.createServer(function (req, res) {
  if (req.method === 'POST' && req.url === '/api') {
    var body = '';
    req.on('data', function (c) { body += c; });
    req.on('end', function () {
      var parsed;
      try { parsed = JSON.parse(body); } catch (e) { parsed = null; }
      var result = parsed ? call(parsed) : { ok: false, error: 'bad_request' };
      // MOCK_DELAY_MS: every answer waits this long, like Apps Script's ~2 s start-up (speed work, 2026-12-02);
      // each request is logged with its start and end so a screen's chain of requests shows
      var t0 = Date.now(), wait = Number(process.env.MOCK_DELAY_MS || 0);
      setTimeout(function () {
        if (wait) console.log('[req] ' + (parsed && parsed.action) + ' ' + (t0 % 100000) + '..' + (Date.now() % 100000) + (process.env.MOCK_LOG_BODY ? ' ' + JSON.stringify(parsed, function (k, v) { return k === 'token' || k === 'password' ? undefined : v; }).slice(0, 160) : ''));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }, wait);
    });
    return;
  }
  // /__mail?to=someone@x — the last email "sent" to that address, rendered,
  // so an invitation can be opened and its button clicked like a real inbox.
  if (req.url.indexOf('/__mail') === 0) {
    var to = decodeURIComponent((/[?&]to=([^&]+)/.exec(req.url) || [])[1] || '');
    var mails = ctx._debug.mailLog.filter(function (m) { return !to || m.to === to; });
    var last = mails[mails.length - 1];
    res.writeHead(last ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(last ? (last.html || '<pre>' + String(last.body).replace(/</g, '&lt;') + '</pre>') : 'no mail');
    return;
  }
  // POST /__save?name=x.xlsx — keeps a file the page built (an export) in
  // .superpowers/exports (git-ignored), so it can be opened in Excel and checked
  if (req.method === 'POST' && req.url.indexOf('/__save') === 0) {
    var nm = decodeURIComponent((/[?&]name=([^&]+)/.exec(req.url) || [])[1] || 'export.bin').replace(/[\\\/:*?"<>|]/g, '-');
    var chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
      var dir = path.join(ROOT, '.superpowers', 'exports');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, nm), Buffer.concat(chunks));
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('saved ' + nm);
    });
    return;
  }
  var reqPath = req.url.split('?')[0];
  if (reqPath === '/') reqPath = '/index.html';
  // only files inside the app folder (security review 2026-10-04: ../ reached the whole disk)
  try { reqPath = decodeURIComponent(reqPath); } catch (e) { res.writeHead(400); res.end('bad path'); return; }
  var rootDir = path.resolve(ROOT), filePath = path.resolve(rootDir, '.' + path.sep + path.normalize(reqPath));
  if (filePath.indexOf(rootDir + path.sep) !== 0) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(filePath, function (err, data) {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
  // this machine only: never the local network (security review 2026-10-04)
}).listen(PORT, '127.0.0.1', function () {
  // BGC_TFA_REQUIRED=1: admin and finance must set up two-step sign-in, as live (seeding above ran without it)
  if (process.env.BGC_TFA_REQUIRED) { ctx.TFA_REQUIRED_ROLES_ = ['admin', 'finance']; console.log('two-step sign-in required for admin and finance'); }
  console.log('serving on 127.0.0.1:' + PORT);
});
