/**
 * Odoo matching: what is a branch, a car, or neither, and each counted once (index.html, odKind_ / odCount_).
 * Run: node tests/odoo-kinds.js
 */
var fs = require('fs'), path = require('path'), vm = require('vm');
var src = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
function lift(from, to) { var a = src.indexOf(from), b = src.indexOf(to, a); if (a < 0 || b < 0) throw new Error('not found: ' + from); return src.slice(a, b); }
var ctx = vm.createContext({});
vm.runInContext(lift('function normName_(s){', '\n}') + '\n}\n' + lift('function odDigits_(', 'function odIsCylinder_('), ctx);
var pass = 0, fail = 0;
function check(c, l) { if (c) pass++; else { fail++; console.log('FAIL: ' + l); } }
check(ctx.odKind_('North/AAA 1234', 'b1') === 'car', 'a plate is a car even when matched to its branch');
check(ctx.odKind_('الشمال/١٢٣٤ ا ب ج', '') === 'car', 'a plate in Arabic digits is a car');
check(ctx.odKind_('سيارة فرع 3', '') === 'car', 'a name that says car is a car');
check(ctx.odKind_('North 2 الشمال', 'b2') === 'store', 'a matched name is a branch, a single digit is not a plate');
check(ctx.odKind_('Head office', '') === 'other', 'an unmatched name is not a branch');
var n = ctx.odCount_([
  { name: 'North الشمال', branchId: 'b1' }, { name: 'North الشمال Store', branchId: 'b1' }, { name: 'الشمال', branchId: 'b1' },
  { name: 'South', branchId: 'b2' }, { name: 'North/AAA 1234', branchId: 'b1' }, { name: '١٢٣٤ ا ا ا', branchId: '' },
  { name: 'Head office', branchId: '' }, { name: 'Head office', branchId: '' }, { name: '__proto__', branchId: '' }]);
check(n.store === 2, 'a branch in three lists counts once (' + n.store + ')');
check(n.car === 1, 'a car listed twice counts once (' + n.car + ')');
check(n.other === 2, 'the rest counts once by name (' + n.other + ')');
var m = ctx.odCount_([{ name: 'North', branchId: 'b1', kind: 'other' }, { name: 'Kiosk', branchId: '', kind: 'store' }, { name: 'Kiosk', branchId: '', kind: 'store' }, { name: 'Depot', branchId: '', kind: 'store' }]);
check(m.other === 1 && m.store === 2 && m.car === 0, 'a type set by hand wins, and an unmatched store counts once by name (' + JSON.stringify(m) + ')');
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
