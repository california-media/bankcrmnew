const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Lead = require('../models/Lead');
const { protect } = require('../middleware/auth.middleware');
const leadCtrl = require('../controllers/lead.controller');

// Sales, CPV and Coordinator work on leads, not on payments: no answer may bring
// them an amount, whatever the route (a button press answers with the whole lead).
// Account Access does the payments. No DB is touched.

process.env.JWT_SECRET = 'staff-money-test';
const id = (c) => c.repeat(24);
const [AGENCY, EMP, LEAD] = [id('3'), id('6'), id('5')];
const staff = (employeeType) => ({ _id: EMP, role: 'employee', employeeType, agency: AGENCY, isActive: true });
const lead = () => ({
  _id: LEAD,
  customerName: 'Aisha',
  status: 'approved',
  loanAmount: 100000,
  commission: 60,
  grossCommission: 850,
  commissionStatus: 'pending',
  commissionPaidAt: new Date('2026-12-01T00:00:00Z'),
  commissionTakenBack: 5,
  commissionLoanAmount: 90000,
  payoutHistory: [{ amount: 60 }],
  agentCommissionType: 'fixed',
  agentCommissionValue: 60,
  holdAmount: 6,
  holdClawbackDeducted: 1,
  agencyOverrideClawbackDeducted: 2,
  cardProduct: { name: 'Card', commissionBrackets: [{ level: 'A', minimumSalary: 5000, feeType: 'free', receivable: 850, payable: 60, agencyOverride: 40, agencyOverridePct: 0.2 }] },
});

async function answer(t, user, body) {
  t.mock.method(User, 'findById', () => ({ select: async () => user }));
  let sent;
  const res = { status() { return this; }, json(b) { sent = JSON.parse(JSON.stringify(b)); return this; } };
  await protect({ headers: { authorization: `Bearer ${jwt.sign({ id: 'x' }, process.env.JWT_SECRET)}` } }, res, () => {});
  res.json(body);
  return sent;
}

for (const type of ['sales', 'cpv', 'coordinator']) {
  test(`${type}: no amount in any answer, the rest of the lead stays`, async (t) => {
    const clean = {
      _id: LEAD, customerName: 'Aisha', status: 'approved', loanAmount: 100000,
      cardProduct: { name: 'Card', commissionBrackets: [{ level: 'A', minimumSalary: 5000, feeType: 'free' }] },
    };
    assert.deepEqual(await answer(t, staff(type), lead()), clean);
    assert.deepEqual(await answer(t, staff(type), { leads: [lead()], count: 1 }), { leads: [clean], count: 1 });
  });
}

test('Account Access keeps the amounts', async (t) => {
  const out = await answer(t, staff('account'), lead());
  assert.equal(out.commission, 60);
  assert.equal(out.grossCommission, 850);
  assert.equal(out.cardProduct.commissionBrackets[0].payable, 60);
});

test('the owner of the agency keeps the amounts', async (t) => {
  const out = await answer(t, { _id: AGENCY, role: 'agency', isActive: true }, lead());
  assert.equal(out.commission, 60);
  assert.equal(out.grossCommission, 850);
});

test('Reference No.: Sales and CPV change it only on a lead that is theirs', async (t) => {
  const stored = { _id: LEAD, agency: AGENCY, assignedSalesEmployee: EMP, referenceNo: '', customerDetailsHistory: [], async save() {} };
  const match = (f) => Object.entries(f).every(([k, v]) => (k === '$or' ? v.some(match) : String(stored[k]) === String(v)));
  t.mock.method(Lead, 'findOne', async (f) => (match(f) ? stored : null));
  const press = async (user) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; } };
    await leadCtrl.updateReferenceNo({ user, params: { id: LEAD }, body: { referenceNo: 'R1' } }, res);
    return res.statusCode;
  };
  assert.equal(await press(staff('sales')), 200);
  assert.equal(await press({ ...staff('sales'), _id: id('7') }), 404);
  assert.equal(await press({ ...staff('cpv'), _id: id('7') }), 404);
  // These two open every lead of their agency.
  assert.equal(await press({ ...staff('coordinator'), _id: id('8') }), 200);
  assert.equal(await press({ ...staff('account'), _id: id('8') }), 200);
  assert.equal(await press({ ...staff('coordinator'), _id: id('8'), agency: id('4') }), 404);
});
