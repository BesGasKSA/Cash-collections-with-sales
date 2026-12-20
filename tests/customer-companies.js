/**
 * Customer companies above their branches (2026-12-17): one legal company, several branch customers.
 * Suggest from the names, apply after the admin confirms, the company's legal identity, its
 * consolidated statement, one head-office payment over the branches, the quotation and contract
 * made with the company and seen on every branch, the credit limit over all branches, and the
 * company as the buyer on a branch's tax invoice. Invented names only.
 * Run: TZ=UTC node tests/customer-companies.js
 */
var harness = require('./stub-harness');
var pass = 0, fail = 0;
function check(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL: ' + label); } }

var c = harness.buildContext(), S = c.SHEETS, salt = c.randomSalt_();
function call(p) { try { return c.route_(p); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } }
function user(id, role) { c.writeRow(S.USERS, { id: id, name: id, email: id + '@example.test', role: role, active: true, language: 'en', salt: salt, pass: c.hashPw_('Bootstrap#1', salt), mustChangePw: false }); }
function tok(id) { return call({ action: 'login', email: id + '@example.test', password: 'Bootstrap#1' }).token; }
function cust(id) { return c.readSheet(S.CUSTOMERS).filter(function (x) { return x.id === id; })[0]; }

['ccAdm:admin', 'ccFin:finance', 'ccOps:operations_manager', 'ccDep:deputy_operations_manager', 'ccBm:store_manager'].forEach(function (x) { var p = x.split(':'); user(p[0], p[1]); });
c.writeRow(S.PRODUCTS, { id: 'cp1', code: 'PR-1', name: 'Gas refill 11 kg', type: 'goods', unitPrice: 20, active: true });
// one company kept as four customers, a head office named as the company, and two unrelated customers
c.writeRow(S.CUSTOMERS, { id: 'k1', code: 'CUS-0001', name: 'Falcon Kitchens Co - North Branch', active: true, deliveryFees: { cp1: 2 } });
c.writeRow(S.CUSTOMERS, { id: 'k2', code: 'CUS-0002', name: 'Falcon Kitchens Co-South Branch', active: true, deliveryFees: { cp1: 2 } });
c.writeRow(S.CUSTOMERS, { id: 'k3', code: 'CUS-0003', name: 'Falcon Kitchens Co - Camp', active: true, deliveryFees: { cp1: 3 } });
c.writeRow(S.CUSTOMERS, { id: 'k0', code: 'CUS-0004', name: 'Falcon Kitchens Co', active: true, deliveryFees: { cp1: 2 } });
c.writeRow(S.CUSTOMERS, { id: 'z1', code: 'CUS-0005', name: 'Lone Bakery', active: true });
c.writeRow(S.CUSTOMERS, { id: 'z2', code: 'CUS-0006', name: 'Odd Cafe - Main', active: true });
c.resetExecMemo_();
var adm = tok('ccAdm'), fin = tok('ccFin'), ops = tok('ccOps'), dep = tok('ccDep'), bm = tok('ccBm');
var subC, today = c.todayRiyadh_();
function ago(n) { var d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }

check(call({ action: 'adminSetConfig', token: adm, data: { company: { nameAr: 'Seller Co', nameEn: 'Seller Co', crNumber: '1010000000', unifiedNo: '7001234567', vatNumber: '300000000000013',
  buildingNo: '1111', city: 'Riyadh', district: 'D', street: 'S', postalCode: '13226', bankName: 'Bank', iban: 'SA0380000000608010167519', signatoryName: 'Boss', signatoryTitle: 'CEO', signatoryPhone: '0500000000' } } }).ok, 'the seller profile is set');
console.log('--- suggestions from the names ---');
check(call({ action: 'suggestCustomerCompanies', token: fin }).error === 'forbidden', 'only the admin organises customers (master data)');
var sg = call({ action: 'suggestCustomerCompanies', token: adm });
var g = (sg.groups || [])[0];
check(sg.ok && sg.groups.length === 1, 'one group: a single "<company> - <branch>" customer is not a group (' + JSON.stringify(sg.groups && sg.groups.map(function (x) { return x.name; })) + ')');
check(g && g.name === 'Falcon Kitchens Co' && g.branches.length === 4, 'the company with its three branches and its head office');
check(g && g.branches[0].customerId === 'k0' && g.branches[0].branchName === '', 'the customer named as the company is its head office, listed first');
check(g && g.branches.filter(function (b) { return b.customerId === 'k2'; })[0].branchName === 'South Branch', 'a dash with no spaces splits too');

console.log('--- applying the confirmed groups ---');
var bad = call({ action: 'applyCustomerCompanies', token: adm, groups: [{ name: 'Falcon Kitchens Co', branches: [{ customerId: 'k1' }, { customerId: 'nope' }] }] });
check(bad.error === 'unknown_customer' && !c.readSheet(S.CUSTOMER_COMPANIES).length, 'one bad line stops the whole apply; nothing is written');
check(call({ action: 'applyCustomerCompanies', token: adm, groups: [{ name: 'Falcon Kitchens Co', branches: [{ customerId: 'k1' }, { customerId: 'k1' }] }] }).error === 'duplicate_line', 'a customer is listed once');
var ap = call({ action: 'applyCustomerCompanies', token: adm, groups: [{ name: 'Falcon Kitchens Co', branches: g.branches.map(function (b) { return { customerId: b.customerId, branchName: b.branchName || 'Head office' }; }) }] });
var co = ap.companies && ap.companies[0];
check(ap.ok && co && /^CG-\d+$/.test(co.code) && co.branches === 4, 'the company is created with a CG number (' + (ap.error || (co && co.code)) + ')');
check(cust('k1').companyId === co.id && cust('k1').branchName === 'North Branch' && cust('k1').name === 'Falcon Kitchens Co - North Branch', 'a branch keeps its id and name and gains the company and its branch name');
check(cust('k0').branchName === 'Head office', 'the head office gets the name the admin typed');
check(call({ action: 'applyCustomerCompanies', token: adm, groups: [{ name: 'falcon  kitchens co', branches: [{ customerId: 'z1' }] }] }).error === 'company_exists', 'the same company name is not created twice (spacing and case ignored)');
check(call({ action: 'setCustomerBranches', token: adm, companyId: 'x', branches: [{ customerId: 'z1' }] }).error === 'not_found', 'an unknown company is refused');
check(c.readSheet(S.AUDIT).filter(function (a) { return a.action === 'customer_branch_set'; }).length === 4, 'each branch joining is audited');
// the customer form cannot move a customer between companies
call({ action: 'adminSaveEntity', token: adm, kind: 'customer', id: 'k1', data: { name: 'Falcon Kitchens Co - North Branch', companyId: '', branchName: 'x' } });
check(cust('k1').companyId === co.id && cust('k1').branchName === 'North Branch', 'saving the customer form leaves the company link alone');
check(call({ action: 'suggestCustomerCompanies', token: adm }).groups.length === 0, 'grouped customers are no longer suggested');

console.log('--- the company\'s legal identity ---');
var sp = call({ action: 'saveCustomerCompany', token: adm, company: { id: co.id }, profile: { legalName: 'Falcon Kitchens Company Ltd', crNumber: '1010101010', unifiedNo: '7000000001',
  vatNumber: '300000000000003', city: 'Riyadh', district: 'Olaya', street: 'Main Rd', buildingNo: '1234', postalCode: '12345', contactName: 'Signer', contactTitle: 'CEO', creditLimit: '1000' } });
check(sp.ok && sp.company.legalName === 'Falcon Kitchens Company Ltd' && sp.company.creditLimit === 1000, 'the admin sets the legal identity and credit limit on the company (' + (sp.error || 'ok') + ')');
check(call({ action: 'saveCustomerCompany', token: fin, company: { id: co.id }, profile: { crNumber: '1010101011' } }).error === 'forbidden', 'finance does not edit master data');
var lg = call({ action: 'saveCustomerProfile', token: adm, customerId: 'k1', profile: { vatNumber: '300000000000003' } });
check(lg.error === 'legal_on_company' && lg.companyId === co.id, 'a branch\'s legal fields belong to its company');
check(call({ action: 'saveCustomerProfile', token: adm, customerId: 'k1', profile: { street: 'North St', phone: '0500000001' } }).ok && cust('k1').street === 'North St', 'a branch keeps its own site address');
check(call({ action: 'saveCustomerProfile', token: adm, companyId: co.id, profile: { contactPhone: '0500000009' } }).company.contactPhone === '0500000009', 'the profile screen saves the company too');

console.log('--- the buyer on a branch\'s tax invoice ---');
var b1 = c.buyerOf_(cust('k1'));
check(b1.name === 'Falcon Kitchens Company Ltd' && b1.vatNumber === '300000000000003' && b1.address.street === 'Main Rd', 'the buyer is the legal company with its VAT and national address');
check(b1.site && b1.site.branchName === 'North Branch' && b1.site.address.street === 'North St' && b1.id === 'k1', 'the branch is the site supplied, and the invoice stays on the branch\'s account');
check(c.buyerOf_(cust('z1')).name === 'Lone Bakery' && !c.buyerOf_(cust('z1')).site, 'a customer with no company is its own buyer, as before');

console.log('--- the consolidated statement ---');
function sale(id, custId, date, amt) { c.writeRow(S.ENTRIES, { id: id, date: date, createdAt: date + 'T08:00:00Z', sourceType: 'store', locationId: 'L1', creditCustomerId: custId, creditSales: amt, cashSales: amt, creditFeeRule: 2, vatRate: 0.15 }); }
sale('e1', 'k1', ago(70), 400); sale('e2', 'k2', ago(40), 250.55); sale('e3', 'k3', ago(10), 99.45); sale('e4', 'z1', ago(5), 1000);
c.writeRow(S.CUSTOMER_PAYMENTS, { id: 'p0', customerId: 'k1', date: ago(30), amount: 100, method: 'bank', ref: 'OLD-1', voided: false, createdAt: ago(30) + 'T09:00:00Z' });
c.resetExecMemo_();
var st = call({ action: 'companyStatement', token: fin, companyId: co.id });
var sumBranches = st.branches.reduce(function (s, b) { return s + b.closing; }, 0);
var each = ['k1', 'k2', 'k3', 'k0'].reduce(function (s, id) { return s + call({ action: 'getCustomerStatement', token: fin, customerId: id }).closing; }, 0);
check(st.ok && st.lines.length === 4 && st.lines.every(function (l) { return l.siteName; }), 'every sale and payment of every branch, each naming its branch (' + (st.error || st.lines.length) + ')');
check(Math.round(st.closing * 100) === Math.round(sumBranches * 100) && Math.round(st.closing * 100) === Math.round(each * 100), 'the company balance is the sum of its branches to the halala (' + st.closing + ' / ' + each + ')');
check(st.lines.every(function (l) { return l.customerId !== 'z1'; }), 'another customer\'s sales stay out');
check(Math.round((st.aging.d0_30 + st.aging.d31_60 + st.aging.d61_90 + st.aging.d90) * 100) === Math.round(st.closing * 100), 'the aging adds up to the balance');
check(call({ action: 'companyStatement', token: bm, companyId: co.id }).error === 'forbidden', 'a branch manager does not read customer accounts');

console.log('--- one head-office transfer over several branches ---');
check(call({ action: 'recordCompanyPayment', token: fin, companyId: co.id, date: today, ref: 'TRF-9', allocations: [{ customerId: 'z1', amount: 10 }] }).error === 'not_a_branch', 'only the company\'s own branches take a share');
var pay = call({ action: 'recordCompanyPayment', token: fin, companyId: co.id, date: today, ref: 'TRF-9', note: 'head office', allocations: [{ customerId: 'k1', amount: 300 }, { customerId: 'k2', amount: 200.55 }, { customerId: 'k3', amount: 0 }] });
check(pay.ok && pay.payments.length === 2 && pay.total === 500.55, 'one transfer becomes one payment per branch it pays, zero shares skipped (' + (pay.error || pay.total) + ')');
check(pay.payments.every(function (p) { return p.groupRef === 'TRF-9' && p.companyId === co.id; }), 'each share carries the transfer reference and the company');
check(call({ action: 'recordCompanyPayment', token: fin, companyId: co.id, date: today, ref: 'trf-9', allocations: [{ customerId: 'k1', amount: 1 }] }).error === 'payment_exists', 'the same reference is not recorded again for a branch');
c.resetExecMemo_();
var st2 = call({ action: 'companyStatement', token: fin, companyId: co.id });
check(Math.round((st.closing - st2.closing) * 100) === 50055, 'the company balance falls by the transfer');
check(call({ action: 'getCustomerStatement', token: fin, customerId: 'k1' }).closing === 0, 'and each branch by its own share');

var pay2 = call({ action: 'recordCompanyPayment', token: fin, companyId: co.id, date: today, ref: 'WRONG-1', allocations: [{ customerId: 'k2', amount: 5 }, { customerId: 'k3', amount: 6 }] });
check(call({ action: 'voidCompanyPayment', token: fin, companyId: co.id, ref: 'WRONG-1' }).error === 'reason_required', 'voiding needs a reason');
check(call({ action: 'voidCompanyPayment', token: ops, companyId: co.id, ref: 'WRONG-1', reason: 'x' }).error === 'forbidden', 'only who records payments voids them');
var vd = call({ action: 'voidCompanyPayment', token: fin, companyId: co.id, ref: 'WRONG-1', reason: 'typed twice' }); c.resetExecMemo_();
check(pay2.ok && vd.ok && vd.count === 2 && call({ action: 'companyStatement', token: fin, companyId: co.id }).closing === st2.closing, 'a wrong transfer is voided whole, every branch\'s share');

console.log('--- quotation and contract with the company ---');
check(call({ action: 'saveQuotation', token: dep, quotation: { customerId: 'k1', lines: [{ productId: 'cp1', qty: 10 }] } }).error === 'use_company', 'a branch is quoted through its company');
var q = call({ action: 'saveQuotation', token: dep, quotation: { customerId: co.id, lines: [{ productId: 'cp1', qty: 10 }] }, clientRef: 'cq1' });
check(q.ok && q.quotation.lines[0].unitPrice === 22, 'the company is quoted at the product price plus the delivery fee most branches carry (' + (q.error || q.quotation.lines[0].unitPrice) + ')');
check(call({ action: 'submitQuotation', token: dep, id: q.quotation.id }).ok, 'submitted');
check(call({ action: 'decideQuotation', token: ops, id: q.quotation.id, decision: 'approve' }).ok, 'approved by someone else');
check(call({ action: 'acceptQuotation', token: dep, id: q.quotation.id }).ok, 'accepted by the customer');
var k = call({ action: 'createContract', token: dep, quotationId: q.quotation.id, clientRef: 'cc1' });
check(k.ok && /North Branch/.test(k.contract.terms.deliveryPoints) && /Head office/.test(k.contract.terms.deliveryPoints), 'the contract\'s delivery points are the company\'s branches (' + (k.error || k.contract.terms.deliveryPoints) + ')');
var txt = k.contract.doc.blocks.map(function (b) { return b.x + ' ' + (b.y || ''); }).join('\n');
check(txt.indexOf('Falcon Kitchens Company Ltd') >= 0 && txt.indexOf('1010101010') >= 0 && txt.indexOf('7000000001') >= 0, 'Party Two is the legal company');
check(call({ action: 'saveContract', token: dep, contract: { id: k.contract.id, startDate: ago(1) } }).ok && (subC = call({ action: 'submitContract', token: dep, id: k.contract.id })).ok, 'the contract is submitted (' + (subC.error || 'ok') + ' ' + (subC.fields || []) + ')');
var appr = call({ action: 'decideContract', token: fin, id: k.contract.id, decision: 'approve' });
check(appr.ok && appr.contract.stamp, 'approved and stamped (' + (appr.error || 'ok') + ')');
c.resetExecMemo_();
var meta = call({ action: 'listMeta', token: bm });
var mk1 = meta.customers.filter(function (x) { return x.id === 'k1'; })[0];
check(mk1 && mk1.contract && mk1.contract.no === k.contract.txNo && mk1.companyId === co.id, 'every branch shows the company\'s contract in the credit-sale form');
var mco = (meta.customerCompanies || []).filter(function (x) { return x.id === co.id; })[0];
check(mco && mco.name === 'Falcon Kitchens Co' && mco.legalName === undefined && mco.vatNumber === undefined, 'a branch manager sees the company name, not its legal data');
check(call({ action: 'listMeta', token: fin }).customerCompanies.filter(function (x) { return x.id === co.id; })[0].vatNumber === '300000000000003', 'company-wide roles see the legal identity');

console.log('--- the credit limit over every branch together ---');
sale('e5', 'k3', today, 1500); c.resetExecMemo_();
var pa = call({ action: 'myPendingActions', token: fin });
var lim = (pa.items || []).filter(function (i) { return i.kind === 'credit_over_limit'; });
check(lim.length === 1 && lim[0].refId === co.id && lim[0].company, 'one alert for the company, not one per branch (' + JSON.stringify(lim.map(function (i) { return i.refId; })) + ')');
var stNow = call({ action: 'companyStatement', token: fin, companyId: co.id });
check(lim[0] && Math.round(lim[0].amount * 100) === Math.round((stNow.closing - 1000) * 100), 'by how much all branches together are over the company\'s limit');

console.log('--- taking a branch out, removing a company ---');
check(call({ action: 'deleteCustomerCompany', token: adm, id: co.id }).error === 'has_children', 'a company with branches is not removed');
check(call({ action: 'setCustomerBranches', token: adm, companyId: null, branches: [{ customerId: 'k0' }] }).ok && !cust('k0').companyId && !cust('k0').branchName, 'a branch is taken out and stands alone again');
var co2 = call({ action: 'saveCustomerCompany', token: adm, company: { name: 'Empty Group' } });
check(co2.ok && /^CG-/.test(co2.company.code) && co2.company.code !== co.code, 'a new company gets the next CG number');
check(call({ action: 'deleteCustomerCompany', token: adm, id: co2.company.id }).ok, 'an empty company is removed');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
