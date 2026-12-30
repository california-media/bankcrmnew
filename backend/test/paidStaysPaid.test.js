const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const XLSX = require('xlsx');
const Lead = require('../models/Lead');
const User = require('../models/User');
const Bank = require('../models/Bank');
const LoanProduct = require('../models/LoanProduct');
const AccountProduct = require('../models/AccountProduct');
const EmployeeStatus = require('../models/EmployeeStatus');
const Notification = require('../models/Notification');
const PayoutCorrection = require('../models/PayoutCorrection');
const LeadDeletionLog = require('../models/LeadDeletionLog');
const { planClawback } = require('../services/clawback.service');
const { PAID_PART_MESSAGE, JUST_CHANGED_MESSAGE } = require('../services/leadMoney.service');
const ctrl = require('../controllers/lead.controller');

// A lead whose money was paid: it can't be paid again, and what is no longer due
// comes back once. Loan of 500,000: agent 0.6% = 3,000, super agent 0.4% = 2,000.
// No DB is touched.

const AGENT = 'dddddddddddddddddddddddd';
const SUPER = 'ffffffffffffffffffffffff';
const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const LOAN = 'cccccccccccccccccccccccc';
const LOAN_2 = 'cccccccccccccccccccccc22';
const BANK = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const ADMIN = { _id: 'eeeeeeeeeeeeeeeeeeeeeeee', role: 'admin', adminScope: null, name: 'Admin' };
const LEVEL = { minimumSalary: 0, receivable: 1, payable: 0.6, agencyOverridePct: 0.4 };

const leadDoc = (extra = {}) => Lead.hydrate({
  _id: '5aaaaaaaaaaaaaaaaaaaaaa1', leadNumber: 'LD-1', customerName: 'Claire', phone: '971500000000',
  productType: 'loan', loanProduct: LOAN, loanAmount: 500000, customerSalary: 9000, bank: BANK, commissionRuleVersion: 2,
  agency: AGENCY, agent: AGENT, superAgent: SUPER, status: 'approved', agencyPaymentStatus: 'pending',
  grossCommission: 5000, commission: 3000, commissionStatus: 'pending',
  agencyOverrideAgency: SUPER, agencyOverrideAmount: 2000, agencyOverrideStatus: 'paid', agencyOverridePaidAt: new Date('2026-12-05'),
  statusHistory: [{ status: 'approved', changedAt: new Date('2026-12-02') }],
  ...extra,
});

function world(t, lead, { level = LEVEL, levels = [level], due = 0, miss = 0 } = {}) {
  const seen = { saves: 0, debts: [], corrections: [], deleted: 0 };
  const chain = (doc) => { const c = { select: () => c, session: () => c, populate: () => c, sort: () => c, lean: async () => doc, then: (ok, no) => Promise.resolve(doc).then(ok, no) }; return c; };
  t.mock.method(Lead, 'findById', () => { seen.reads = (seen.reads || 0) + 1; return chain(typeof lead === 'function' ? lead(seen.reads) : lead); });
  t.mock.method(Lead, 'findOne', async () => lead);
  t.mock.method(Lead.prototype, 'save', async function save() {
    seen.saves += 1;
    if (seen.saves <= miss) throw new mongoose.Error.DocumentNotFoundError('x');
    return this;
  });
  t.mock.method(Lead.prototype, 'populate', async function populate() { return this; });
  t.mock.method(Lead, 'deleteOne', async (filter) => { seen.deleteFilter = filter; seen.deleted += 1; return { deletedCount: miss ? 0 : 1 }; });
  t.mock.method(LeadDeletionLog, 'create', async (d) => { seen.log = d; return d; });
  t.mock.method(LoanProduct, 'findById', () => chain({ _id: LOAN, name: 'Loan', bank: BANK, commissionBrackets: levels }));
  t.mock.method(LoanProduct, 'findOne', async () => ({ _id: LOAN, name: 'Loan', bank: BANK, agency: AGENCY, commissionBrackets: levels }));
  t.mock.method(Bank, 'findById', () => chain({ _id: BANK, name: 'ADCB' }));
  t.mock.method(Bank, 'findOne', async () => ({ _id: BANK, name: 'ADCB' }));
  t.mock.method(EmployeeStatus, 'findById', () => chain(null));
  t.mock.method(EmployeeStatus, 'findOne', () => chain(null));
  t.mock.method(User, 'find', () => chain([]));
  t.mock.method(User, 'findById', () => chain({ role: 'agent', clawbackDue: due }));
  t.mock.method(User, 'updateOne', async (f, u) => { seen.debts.push(u.$inc.clawbackDue); return { matchedCount: 1 }; });
  t.mock.method(PayoutCorrection, 'create', async (docs) => { seen.corrections.push(...docs); return docs; });
  seen.notes = [];
  t.mock.method(Notification, 'insertMany', async (docs) => { seen.notes.push(...docs); return docs; });
  t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  return seen;
}

const call = async (handler, body = {}, user = ADMIN) => {
  const res = { statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  await ctrl[handler]({ params: { id: '5aaaaaaaaaaaaaaaaaaaaaa1' }, body, user }, res);
  return res;
};
const importRows = async (rows) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Leads');
  const res = { statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  await ctrl.importLeads({ user: ADMIN, file: { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) } }, res);
  return res.body;
};

// ── status ──────────────────────────────────────────────────────────

test('a lead with a paid share cannot be moved back to submitted', async (t) => {
  const lead = leadDoc();
  const seen = world(t, lead);
  const res = await call('updateStatus', { status: 'submitted' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, PAID_PART_MESSAGE);
  assert.equal(seen.saves, 0);
});

test('a lead with nothing paid can still be moved back by admin', async (t) => {
  const lead = leadDoc({ agencyOverrideStatus: 'pending', agencyOverridePaidAt: undefined });
  world(t, lead);
  const res = await call('updateStatus', { status: 'submitted' });
  assert.equal(res.statusCode, 200);
  assert.equal(lead.status, 'submitted');
});

test('an old Excel sheet cannot move a paid lead back either', async (t) => {
  const seen = world(t, leadDoc());
  const out = await importRows([{ 'Lead No': 'LD-1', 'Lead Status': 'Submitted' }]);
  assert.equal(out.updated, 0);
  assert.match(out.failed[0].reason, /already paid/);
  assert.equal(seen.saves, 0);
});

test('disbursal keeps a paid share although the product changed since', async (t) => {
  const lead = leadDoc();
  const seen = world(t, lead, { level: { ...LEVEL, agencyOverridePct: 0.9 } });
  const res = await call('updateStatus', { status: 'disbursed' });
  assert.equal(res.statusCode, 200);
  assert.equal(lead.agencyOverrideStatus, 'paid');
  assert.equal(lead.agencyOverrideAmount, 2000);
  assert.deepEqual(seen.debts, []);
});

test('rejecting takes the paid share back once', async (t) => {
  const lead = leadDoc();
  const seen = world(t, lead);
  const res = await call('updateStatus', { status: 'rejected' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.debts, [2000]);
  assert.equal(lead.agencyOverrideStatus, 'clawed_back');
  assert.equal(lead.commissionStatus, 'none');
});

const moneyNotes = (seen) => seen.notes.filter((n) => n.type === 'reward_clawed_back').map((n) => [String(n.recipient), n.title, n.body, String(n.lead)]);

test('who has to give money back is told, with the amount; nobody else is', async (t) => {
  let seen = world(t, leadDoc());
  await call('updateStatus', { status: 'rejected' });
  assert.deepEqual(moneyNotes(seen), [[SUPER, 'Reward Taken Back', 'Claire: AED 2,000 was taken back. Lead rejected. It is kept from your next payouts.', '5aaaaaaaaaaaaaaaaaaaaaa1']]);
  t.mock.restoreAll();
  // Nothing was paid: nothing to give back.
  seen = world(t, leadDoc({ agencyOverrideStatus: 'pending', agencyOverridePaidAt: undefined }));
  await call('updateStatus', { status: 'rejected' });
  assert.deepEqual(moneyNotes(seen), []);
});

test('a rejection undone: the person is told the money is theirs again', async (t) => {
  const seen = world(t, rejected(), { due: 500 });
  await call('undoRejection');
  assert.deepEqual(moneyNotes(seen), [[SUPER, 'Reward Given Back', 'Claire: AED 2,000 is yours again. Rejection undone.', '5aaaaaaaaaaaaaaaaaaaaaa1']]);
});

test('a lower loan amount after a payment: told about the difference', async (t) => {
  const seen = world(t, leadDoc());
  await call('updateLoanAmount', { loanAmount: 400000 });
  assert.deepEqual(moneyNotes(seen).map((n) => n[2]), ['Claire: AED 400 was taken back. Lead amount changed. It is kept from your next payouts.']);
});

test('a payout that lands at the same moment: the lead is read again and the money taken back', async (t) => {
  const seen = world(t, (n) => (n === 1 ? leadDoc({ agencyOverrideStatus: 'pending', agencyOverridePaidAt: undefined }) : leadDoc()), { miss: 1 });
  const res = await call('updateStatus', { status: 'rejected' });
  assert.equal(res.statusCode, 200);
  assert.equal(seen.reads, 2);
  assert.deepEqual(seen.debts, [2000]);
});

test('still changing after three tries: a clear message, nothing saved', async (t) => {
  const seen = world(t, () => leadDoc(), { miss: 99 });
  const res = await call('updateStatus', { status: 'rejected' });
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /try again/);
  assert.deepEqual(seen.debts, []);
});

// ── undo rejection ──────────────────────────────────────────────────

const rejected = (extra = {}) => leadDoc({
  status: 'rejected', commission: 0, commissionStatus: 'none', grossCommission: 0, agencyOverrideStatus: 'clawed_back', agencyOverrideTakenBack: 2000,
  statusHistory: [{ status: 'approved', changedAt: new Date('2026-12-02') }, { status: 'rejected' }], ...extra,
});

test('Undo Rejection after a paid share: paid again, debt gone, not payable twice', async (t) => {
  const lead = rejected();
  const seen = world(t, lead, { due: 2000 });
  const res = await call('undoRejection');
  assert.equal(res.statusCode, 200);
  assert.equal(lead.status, 'approved');
  assert.equal(lead.agencyOverrideStatus, 'paid');
  assert.equal(lead.agencyOverrideTakenBack, 0);
  assert.ok(lead.agencyOverridePaidAt);
  assert.equal(lead.commissionStatus, 'pending');
  assert.deepEqual(seen.debts, [-2000]);
  assert.equal(seen.corrections.length, 0);
});

test('Undo Rejection when the debt was already repaid: the rest is a correction', async (t) => {
  const seen = world(t, rejected(), { due: 500 });
  await call('undoRejection');
  assert.deepEqual(seen.debts, [-500]);
  assert.equal(seen.corrections[0].amount, 1500);
});

test('Undo Rejection stays refused when the agent or the agency payment moved, or an old paid share was wiped', async (t) => {
  for (const extra of [{ commissionPaidAt: new Date() }, { agencyPaymentStatus: 'received' }, { agencyOverrideStatus: 'none', agencyOverrideAmount: 0 }]) {
    const seen = world(t, rejected(extra));
    assert.equal((await call('undoRejection')).statusCode, 400);
    assert.equal(seen.saves, 0);
    t.mock.restoreAll();
  }
});

// ── loan amount, product, delete, clawback ──────────────────────────

test('loan amount after a paid share: only the difference moves', async (t) => {
  const lead = leadDoc();
  const seen = world(t, lead, { due: 400 });
  assert.equal((await call('updateLoanAmount', { loanAmount: 400000 })).statusCode, 200);
  assert.deepEqual(seen.debts, [400]);
  assert.equal(lead.commission, 2400, 'the unpaid commission follows the new amount');
  await call('updateLoanAmount', { loanAmount: 500000 });
  assert.deepEqual(seen.debts, [400, -400]);
});

test('the product of a lead with a paid part cannot be changed', async (t) => {
  const seen = world(t, leadDoc());
  const res = await call('updateProduct', { bank: BANK, productId: LOAN_2 });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, PAID_PART_MESSAGE);
  assert.equal(seen.saves, 0);
});

test('a lead with a paid or taken-back share cannot be deleted', async (t) => {
  for (const agencyOverrideStatus of ['paid', 'clawed_back']) {
    const seen = world(t, leadDoc({ agencyOverrideStatus }));
    assert.equal((await call('adminDeleteLead')).statusCode, 400);
    assert.equal(seen.deleted, 0);
    t.mock.restoreAll();
  }
});

test('a lead paid at the very moment it is deleted stays', async (t) => {
  const unpaid = () => leadDoc({ agencyOverrideStatus: 'pending', agencyOverridePaidAt: null });
  const seen = world(t, unpaid(), { miss: 1 });
  const res = await call('adminDeleteLead');
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.message, JUST_CHANGED_MESSAGE);
  assert.equal(seen.log, undefined, 'nothing was deleted, so nothing is logged');
  // Deleted only while no money moved: a monthly bonus, a payment or bank money can land in between.
  assert.equal(seen.deleteFilter['slabBonus.payout'], null);
  assert.equal(seen.deleteFilter.clawedBackAt, null);
  assert.equal(seen.deleteFilter.agencyOverrideStatus, 'pending');
  assert.deepEqual(seen.deleteFilter.agencyPaymentStatus, { $nin: ['agency_paid', 'received'] });
  t.mock.restoreAll();

  const free = world(t, unpaid());
  assert.equal((await call('adminDeleteLead')).statusCode, 200);
  assert.equal(free.deleted, 1);
  assert.equal(free.log.leadNumber, 'LD-1');
});

test('a clawback takes only what was not taken back yet', () => {
  const plan = planClawback({
    agent: AGENT, commission: 400, commissionStatus: 'paid', commissionTakenBack: 100, grossCommission: 600, agencyPaymentStatus: 'received',
    agencyOverrideAgency: SUPER, agencyOverrideAmount: 50, agencyOverrideStatus: 'paid', agencyOverrideTakenBack: 20,
  }, { clawingAgencyId: AGENCY });
  assert.equal(plan.agent.debt, 300);
  assert.equal(plan.override.debt, 30);
});

// ── Excel ───────────────────────────────────────────────────────────

const loanRow = (extra = {}) => ({ 'Lead No': 'LD-1', 'Product Type': 'loan', Bank: 'ADCB', 'Product Name': 'Loan', ...extra });

test('Excel: a blank salary and loan amount keep the saved ones, with the super agent\'s part', async (t) => {
  const lead = leadDoc({ agencyOverrideStatus: 'pending', commission: 1, agencyOverrideAmount: 1 });
  world(t, lead);
  const out = await importRows([loanRow()]);
  assert.deepEqual(out.failed, []);
  assert.equal(lead.commission, 3000);
  assert.equal(lead.agencyOverrideAmount, 2000);
  assert.equal(lead.customerSalary, 9000);
});

test('Excel: a paid part keeps its amount', async (t) => {
  const lead = leadDoc();
  const seen = world(t, lead, { level: { ...LEVEL, agencyOverridePct: 0.9 } });
  await importRows([loanRow()]);
  assert.equal(lead.agencyOverrideAmount, 2000);
  assert.equal(lead.agencyOverrideStatus, 'paid');
  assert.deepEqual(seen.debts, []);
});

test('Excel: the amount of a disbursed loan with a paid part is refused', async (t) => {
  const seen = world(t, leadDoc({ status: 'disbursed' }));
  const out = await importRows([loanRow({ 'Loan Amount': 400000 })]);
  assert.match(out.failed[0].reason, /already paid/);
  assert.equal(seen.saves, 0);
});

test('Excel: a rejected lead gets no money back by a product column', async (t) => {
  const lead = rejected({ agencyOverrideStatus: 'none', agencyOverrideAmount: 0, agencyOverrideTakenBack: 0 });
  world(t, lead);
  await importRows([loanRow()]);
  assert.equal(lead.commission, 0);
});

const LEVELS = [{ ...LEVEL, minimumSalary: 5000 }, { ...LEVEL, minimumSalary: 15000, receivable: 1.5, payable: 0.8, agencyOverridePct: 0.6 }];
const salaryRow = (salary) => ({ 'Lead No': 'LD-1', 'Monthly Salary': salary });

test('Excel: a corrected salary alone gives a disbursed lead the amounts of its level', async (t) => {
  const lead = leadDoc({ status: 'disbursed', agencyOverrideStatus: 'pending' });
  world(t, lead, { levels: LEVELS });
  const out = await importRows([salaryRow(20000)]);
  assert.deepEqual(out.failed, []);
  assert.deepEqual([lead.customerSalary, lead.commission, lead.agencyOverrideAmount, lead.grossCommission], [20000, 4000, 3000, 7500]);
});

test('Excel: a salary in the same level leaves the amounts of the approval alone', async (t) => {
  const lead = leadDoc({ status: 'disbursed', agencyOverrideStatus: 'pending', commission: 2500 });
  world(t, lead, { levels: LEVELS });
  await importRows([salaryRow(9500)]);
  assert.deepEqual([lead.customerSalary, lead.commission, lead.agencyOverrideAmount], [9500, 2500, 2000]);
});

test('Excel: a corrected salary does not touch a paid part, nor a rejected lead', async (t) => {
  const paid = leadDoc({ status: 'disbursed' });
  const seen = world(t, paid, { levels: LEVELS });
  await importRows([salaryRow(20000)]);
  assert.deepEqual([paid.commission, paid.agencyOverrideAmount, paid.agencyOverrideStatus], [4000, 2000, 'paid']);
  assert.deepEqual(seen.debts, []);
  t.mock.restoreAll();

  const gone = rejected({ agencyOverrideStatus: 'none', agencyOverrideAmount: 0, agencyOverrideTakenBack: 0 });
  world(t, gone, { levels: LEVELS });
  await importRows([salaryRow(20000)]);
  assert.deepEqual([gone.customerSalary, gone.commission], [20000, 0]);
});

// The bank's money is in: 5,000 were received for this loan.
const received = (extra = {}) => leadDoc({ status: 'disbursed', agencyPaymentStatus: 'received', commissionStatus: 'payable', agencyOverrideStatus: 'pending', ...extra });

test("Excel: with the bank's money in, another loan amount or product is refused", async (t) => {
  const seen = world(t, received());
  let out = await importRows([loanRow({ 'Loan Amount': 900000 })]);
  assert.match(out.failed[0].reason, /already paid/);
  t.mock.method(LoanProduct, 'findOne', async () => ({ _id: LOAN_2, name: 'Loan', bank: BANK, agency: AGENCY, commissionBrackets: [LEVEL] }));
  out = await importRows([loanRow()]);
  assert.match(out.failed[0].reason, /already paid/);
  assert.equal(seen.saves, 0);
});

test("the bank's money that is in is never rewritten by a new salary or price", async (t) => {
  for (const agencyPaymentStatus of ['agency_paid', 'received']) {
    const lead = received({ agencyPaymentStatus });
    world(t, lead, { levels: LEVELS });
    await importRows([salaryRow(20000)]);
    assert.equal(lead.grossCommission, 5000);
    assert.deepEqual([lead.commission, lead.agencyOverrideAmount], [4000, 3000]); // unpaid: the right level
    t.mock.restoreAll();
  }
  // A rejection made by mistake set it to 0: it is there again.
  const back = received({ grossCommission: 0 });
  world(t, back);
  await importRows([loanRow()]);
  assert.equal(back.grossCommission, 5000);
});

test('Change Product on an account lead also changes the account type, so it gets the steps of the new one', async (t) => {
  const lead = leadDoc({
    productType: 'account', loanProduct: undefined, loanAmount: undefined, accountProduct: LOAN, accountType: 'savings_account',
    status: 'approved', agencyOverrideStatus: 'pending',
  });
  world(t, lead);
  const product = { _id: LOAN_2, name: 'Company Account', bank: BANK, accountCategory: 'business', commissionBrackets: [{ minimumSalary: 0, receivable: 400, payable: 80, agencyOverride: 30 }] };
  t.mock.method(AccountProduct, 'findById', () => { const c = { select: () => c, lean: async () => product, then: (ok, no) => Promise.resolve(product).then(ok, no) }; return c; });
  const res = await call('updateProduct', { bank: BANK, productId: LOAN_2 });
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.deepEqual([lead.accountType, lead.commission], ['business_account', 80]);
});

test('a new loan amount before the approval sets no share yet; the approval does', async (t) => {
  const lead = leadDoc({ status: 'submitted', commissionStatus: 'none', agencyOverrideStatus: 'none', agencyOverrideAmount: 0, agencyOverrideAgency: null, statusHistory: [] });
  world(t, lead);
  let res = await call('updateLoanAmount', { loanAmount: 600000 });
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.deepEqual([lead.commission, lead.agencyOverrideAmount, lead.agencyOverrideAgency, lead.agencyOverrideStatus], [3600, 0, null, 'none']);
  res = await call('updateStatus', { status: 'approved' });
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.deepEqual([lead.commission, lead.agencyOverrideAmount, String(lead.agencyOverrideAgency), lead.agencyOverrideStatus], [3600, 2400, SUPER, 'pending']);
});

test('Change Product on a loan lead gives it a loan type of the new product', async (t) => {
  const lead = leadDoc({ loanType: 'new_stl_loan', agencyOverrideStatus: 'pending' });
  world(t, lead);
  const product = { _id: LOAN_2, name: 'Car Loan', bank: BANK, loanCategory: 'auto_loan', commissionBrackets: [LEVEL] };
  t.mock.method(LoanProduct, 'findById', () => { const c = { select: () => c, lean: async () => product, then: (ok, no) => Promise.resolve(product).then(ok, no) }; return c; });
  const res = await call('updateProduct', { bank: BANK, productId: LOAN_2 });
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.equal(lead.loanType, 'auto_loan');
});
