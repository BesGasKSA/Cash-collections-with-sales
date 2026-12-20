/**
 * The customers list grouped by company, and one head-office transfer shared over the branches
 * (index.html, "Customer companies", 2026-12-17). The two pure functions are lifted from the client.
 * Run: node tests/client-companies.js
 */
var fs = require('fs'), path = require('path'), vm = require('vm');
var src = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
function lift(from, to) { var a = src.indexOf(from), b = src.indexOf(to, a); if (a < 0 || b < 0) throw new Error('not found: ' + from); return src.slice(a, b); }
var ctx = vm.createContext({});
vm.runInContext(lift("var CC_SUM_ = [", "Object.assign(READ_ACTIONS, { suggestCustomerCompanies"), ctx);
var pass = 0, fail = 0;
function check(c, l) { if (c) pass++; else { fail++; console.log('FAIL: ' + l); } }
var co = { id: 'co', name: 'Co' }, parent = function (c) { return c.companyId === 'co' ? co : null; };
var rows = [{ c: { id: 'a', companyId: 'co' }, balance: 10.1, owed: 20.2, lastSale: '2026-12-01' }, { c: { id: 'z' }, balance: 5 }, { c: { id: 'b', companyId: 'co' }, balance: 0.2, owed: 0.1, lastSale: '2026-12-09' }];
var g = ctx.ccGroupRows_(rows, parent);
check(g.length === 2 && g[0].co === co && g[0].rows.length === 2 && !g[1].co, 'branches gather under their company, others stand alone');
check(g[0].v.balance === 10.3 && g[0].v.owed === 20.3 && g[0].v.lastSale === '2026-12-09', 'the company row is the sum of its branches, with no float tail');
var tot = g.reduce(function (s, x) { return s + x.v.balance; }, 0);
check(Math.round(tot * 100) === 1530, 'grouping never changes the list total');
var lines = [{ customerId: 'a', date: '2026-10-01', debit: 100, credit: 0 }, { customerId: 'b', date: '2026-10-05', debit: 50.55, credit: 0 },
  { customerId: 'a', date: '2026-11-01', debit: 30, credit: 0 }, { customerId: 'a', date: '2026-11-02', debit: 0, credit: 40 }, { customerId: 'c', date: '2026-11-03', debit: 0, credit: 7 }];
var A = ctx.ccAllocate_(lines, 80);
check(A.by.a === 60 && A.by.b === 20 && A.left === 0, 'the oldest debt first: what is left of a\'s October sale, then b\'s (' + JSON.stringify(A) + ')');
var B = ctx.ccAllocate_(lines, 200);
check(B.by.a === 90 && B.by.b === 50.55 && B.left === 59.45 && B.by.c === undefined, 'what is paid beyond every debt is reported, not put on a branch (' + JSON.stringify(B) + ')');
check(ctx.ccAllocate_(lines, 0.01).by.a === 0.01, 'one halala is allocated exactly');
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
