/** Page functions checked against made-up data. Run: APP_CLIENT=<index.html> node tests/page-review.js */
var fs = require('fs'), path = require('path'), vm = require('vm'), pass = 0, fail = 0;
var html = fs.readFileSync(process.env.APP_CLIENT || path.join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
function fn(n) { var i = html.indexOf('\nfunction ' + n + '('), d = 0, j; if (i < 0) throw new Error('no ' + n); for (j = html.indexOf('{', html.indexOf(')', i)); j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i + 1, j + 1); }
function eq(a, b, l) { a = JSON.stringify(a); b = JSON.stringify(b); if (a === b) pass++; else { fail++; console.log('FAIL: ' + l + ' (got ' + a + ', want ' + b + ')'); } }
var c = { state: { meta: { pos: [] } }, ADY_: {}, adyKeep_: function () {}, adyUk_: function (u) { return u.type + ':' + u.id; }, byId: function (l, id) { return (l || []).filter(function (x) { return x.id === id; })[0]; } };
vm.createContext(c); ['mvtAt_', 'adyPos_', 'adyDone_', 'adyTidy_'].forEach(function (n) { vm.runInContext(fn(n), c); });

// expenses typed first, then an earlier save corrected: they come back however the correction ends
function b(subs) { return { locationId: 'L', submissions: subs, units: [] }; }
function day() { return { L: { rows: {}, mon: [], rep: { sid: 'old' }, sid: 'new', keep: { rows: {}, mon: [{ k: 'expense', a: 50 }], sid: 'kept' } } }; }
c.ADY_ = { d: day() }; c.adyTidy_(b([{ submissionId: 'new', open: true }])); eq(c.ADY_.d.L && c.ADY_.d.L.mon.length, 1, 'the correction was saved after all: the expense is back');
c.ADY_ = { d: day() }; c.adyTidy_(b([{ submissionId: 'old', open: false }])); eq(c.ADY_.d.L && c.ADY_.d.L.sid, 'kept', 'the save being corrected was sent on: the expense is back');
c.ADY_ = { d: day() }; c.adyTidy_(b([{ submissionId: 'old', open: true }])); eq(c.ADY_.d.L.rep.sid, 'old', 'still being corrected: nothing changes');
var all = day(); c.adyDone_(all, 'L'); eq(all.L.mon[0].a, 50, 'the correction was sent: the expense is back');
all = { L: { rows: {}, mon: [], keep: { rows: {}, mon: [] } } }; c.adyDone_(all, 'L'); eq(all.L, undefined, 'nothing set aside: the branch is clean');

// a device that moved from car A to car B on the 2nd
c.state.meta.pos = [{ id: 'P', posId: '77', ownerType: 'car', ownerId: 'B', trail: [{ from: '', ownerType: 'car', ownerId: 'A' }, { from: '2027-01-02', ownerType: 'car', ownerId: 'B' }] }];
c.ADY_ = { date: '2027-01-01' }; eq([c.adyPos_({ type: 'car', id: 'A' }), c.adyPos_({ type: 'car', id: 'B' })], [['77'], []], 'on the 1st it is car A\'s');
c.ADY_ = { date: '2027-01-02' }; eq([c.adyPos_({ type: 'car', id: 'A' }), c.adyPos_({ type: 'car', id: 'B' })], [[], ['77']], 'from the 2nd it is car B\'s');

// what a branch's tile says when nothing was sent through this page
c.t = function (k) { return k; }; c.adySub_ = function (x) { return x; }; vm.runInContext(fn('adyWhere_'), c);
eq(c.adyWhere_({ submissions: [], units: [{ later: true }, { later: true }] }), 'ady_later', 'everything was added after the day');
eq(c.adyWhere_({ submissions: [], units: [{ status: 'whole' }] }), 'ady_moved', 'a day entered as one total is not "added later"');
eq(c.adyWhere_({ submissions: [], units: [{ later: true }, { status: 'entered' }] }), 'ady_moved', 'one unit entered, one added later');
eq(c.adyWhere_({ submissions: ['ady_toRcv'], units: [{ later: true }] }), 'ady_toRcv', 'a sent day says where it is');

// the saved copy of the branch day goes at sign-out only, not with every cache clean-up
eq(fn('clearScreenCache_').indexOf('bgc_adyl_') < 0 && fn('logout').indexOf('bgc_adyl_') > 0, true, 'the saved copy is removed at sign-out only');

// one refusal code, two meanings; and codes that had no words
var L = {}; ['en', 'ar', 'ur'].forEach(function (l) { L[l] = {}; }); var blk = /refusals that showed[^\n]*\n\(function\(\)\{\n  var add = \{[\s\S]*?\n\}\)\(\);/.exec(html)[0], K = {};
vm.runInNewContext('//' + blk, { L: L, ERROR_KEYS_: K, Object: Object });
['month_has_entries', 'not_confirmed', 'too_many_requests', 'submission_reused'].forEach(function (k) { ['en', 'ar', 'ur'].forEach(function (l) { eq(!!L[l][K[k]], true, k + ' has words in ' + l); }); });
vm.runInContext(fn('errMsg_'), c);
eq([c.errMsg_({ error: 'confirm_required', net: 0 }), c.errMsg_({ error: 'confirm_required' })], ['err_confirmReq', 'err_confirmWord'], 'an unconfirmed day, or a word typed wrong');
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
