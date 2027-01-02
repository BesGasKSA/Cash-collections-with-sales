/**
 * The assistant inside the app (2027-01-02): the person's own rights, no message sent, nothing written. Run: node tests/app-assistant.js
 */
var fs = require('fs'), path = require('path'), src = fs.readFileSync(path.join(__dirname, 'transfer-faults.js'), 'utf8');
var mk = new Function('require', src.slice(src.indexOf('var harness'), src.indexOf('\nvar pass = 0')) + '\nreturn mk;')(require);
var pass = 0, fail = 0; function T(n, v, g) { if (v) pass++; else { fail++; console.log('FAIL: ' + n + ' -> ' + JSON.stringify(g === undefined ? v : g).slice(0, 500)); } }
var x = mk(), c = x.c; x.entry(c.yesterdayRiyadh_(), 'car', 'c1', 'A', { enteredBy: 'am1' }); x.entry(c.yesterdayRiyadh_(), 'car', 'c3', 'B', { enteredBy: 'am2', cashSales: 777 });
function ask(u, t, o) { c.resetExecMemo_(); return x.call(Object.assign({ action: 'getAssistant', token: u ? x.tok(u) : '', text: t, lang: 'en' }, o)); }
function snap() { c.resetExecMemo_(); return Object.keys(x.S).filter(function (k) { return k !== 'USERS' && k !== 'AUDIT'; }).map(function (k) { return k + c.readSheet(x.S[k]).length; }).join(); }
c.readSheet(x.S.LOCATIONS).forEach(function (l, i) { c.writeRow(x.S.LOCATIONS, Object.assign({}, l, { name: ['Nakheel', 'Yasmin', 'Rawabi', 'Safwa', 'Zahra'][i % 5] })); }); c.writeRow(x.S.LOCATIONS, { id: 'E1', name: 'Marjan', city: 'City', clusterId: 'K2', collectorUserId: 'col', active: true, createdAt: '2026-01-01T00:00:00Z' }); c.resetExecMemo_();
ask('adm', ''); var s0 = snap(), sent = 0, urls = [], F = c.UrlFetchApp.fetch; c.UrlFetchApp.fetch = function (u, o) { urls.push(u); sent++; return F && F.apply ? { getResponseCode: function () { return 500; }, getContentText: function () { return '{}'; } } : null; };
T('no sign-in, no answer', !ask('', 'sales').ok);
var h = ask('am1', ''); T('an empty question is a greeting', h.ok && h.hello && h.ai === false, h);
var a = ask('am1', 'sales yesterday'); T('sales yesterday', a.ok && a.intent === 'yday' && !!a.text, a);
T('another area\'s figure never appears', a.text.indexOf('777') < 0 && JSON.stringify(a.card).indexOf('777') < 0, a);
T('the admin sees both', /877/.test(JSON.stringify(ask('adm', 'sales yesterday'))), ask('adm', 'sales yesterday'));
var st = ask('am1', 'stock'); T('stock without the AI', st.ok && st.kind === 'stock' && Array.isArray(st.rows), st);
var pr = ask('am1', 'profit'); T('profit is not for an area manager', pr.ok && pr.refused === true, pr);
var pa = ask('adm', 'profit this month'); T('profit for the admin', pa.ok && pa.kind === 'profit' && pa.steps.length === 3, pa);
var mi = ask('adm', 'missing branches'); T('the branches not entered', mi.ok && mi.kind === 'missing' && Array.isArray(mi.rows), mi);
(function () { var all = ask('adm', 'missing branches'), nm = all.rows.length ? all.rows[0][0] : '', one = nm && ask('adm', 'missing branches ' + nm), city = ask('adm', 'stock in City'), sb = ask('adm', 'cylinder sales yesterday');
  T('a named place narrows the branches not entered', !nm || (one.n === 1 && one.rows[0][0] === nm && one.place), [nm, one]);
  T('stock of a whole city says one branch, never "outside your role"', !city.refused && (city.oneBranch === true || !c.waPlace_({ id: 'adm', role: 'admin' }, 'stock in City')), city);
  T('cylinder sales are sales, not stock', sb.kind !== 'stock' && sb.intent === 'yday', sb); })();
T('a free question with the AI off says so', ask('am1', 'why did my branch sell less than usual').unknown === true);
T('stop does not opt out of WhatsApp', ask('am1', 'stop').intent === 'help' && !x.get('USERS', 'am1').waOptOut);
T('nothing sent, nothing written', sent === 0 && snap() === s0, [sent, s0.split(',').filter(function (v) { return snap().split(',').indexOf(v) < 0; })]);
// the AI on
c.setScriptProp_('WA_AI', 'on'); c.setScriptProp_('WA_AI_KEY', 'test-key-1'); c.resetExecMemo_();
var q = ask('am1', 'why did my branch sell less than usual'); T('a free question is handed to the server with the person from the sign-in', q.ok && q.run && q.run.userId === 'am1' && q.run.app === true, q);
T('the caller cannot name another person', ask('am1', 'why did my branch sell less than usual', { userId: 'adm', run: { userId: 'adm' } }).run.userId === 'am1');
var bodies = []; c.UrlFetchApp.fetch = function (u, o) { urls.push(u); var b = JSON.parse(o.payload); bodies.push(b); var n = bodies.length; return { getResponseCode: function () { return 200; }, getContentText: function () { return JSON.stringify(n === 1 ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'daily_sales', input: { date_from: c.yesterdayRiyadh_(), date_to: c.yesterdayRiyadh_() } }, { type: 'tool_use', id: 't2', name: 'send_chart', input: { kind: 'bars', title: 'Sales', items: [['A', 5], ['B', 3]] } }] } : { stop_reason: 'end_turn', content: [{ type: 'text', text: '**Sales** fell' }] }); } }; };
urls.length = 0; c.resetExecMemo_(); var r = c.waAiAnswer_(q.run); T('it answers with text and a chart', r.ok && r.text.indexOf('*Sales* fell') >= 0 && r.chart && r.chart.items.length === 2, r);
T('only the AI is called, never WhatsApp', urls.every(function (u) { return u === c.WA_AI_URL_; }) && urls.length === 2, urls);
T('no file and no action tools in the app', bodies[0].tools.every(function (t) { return t.name !== 'send_file' && t.name !== 'propose_action' && t.name !== 'remember'; }) && bodies[0].system.indexOf('inside the app') > 0);
T('the tools answer with the asker\'s rights', JSON.stringify(bodies[1].messages).indexOf('777') < 0 && JSON.stringify(bodies[1].messages).indexOf('100') > 0, bodies[1].messages);
T('still nothing written', snap() === s0);
T('the key never leaves', JSON.stringify([q, r, a, st]).indexOf('test-key-1') < 0);
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
