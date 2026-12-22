const test = require('node:test');
const assert = require('node:assert/strict');
const Lead = require('../models/Lead');
const User = require('../models/User');
const EmployeeStatus = require('../models/EmployeeStatus');
const Notification = require('../models/Notification');
const commissionService = require('../services/commission.service');
const ctrl = require('../controllers/lead.controller');

// Undo Rejection: a lead rejected by mistake goes back to the stage it had
// before the (latest) rejection. Approved before → Approved again, with the
// commission locked again. No DB is touched: model statics/methods are stubbed.

const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER_AGENCY = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const AGENT = 'dddddddddddddddddddddddd';
const ADMIN = { _id: 'eeeeeeeeeeeeeeeeeeeeeeee', role: 'admin', name: 'Admin' };
const NEW_LEAD = '1111111111111111111111bb';
const APPROVED = '2222222222222222222222aa';
const REJECTED = '2222222222222222222222bb';
const LABELS = {
  'New Lead': { _id: NEW_LEAD, isActive: true },
  Approved: { _id: APPROVED, isActive: false },
  Rejected: { _id: REJECTED, isActive: false },
};

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const rejectedLead = (history, extra = {}) => Lead.hydrate({
  _id: '555555555555555555555555',
  leadNumber: 'LD-X-0001',
  customerName: 'Test Customer',
  phone: '971500000000',
  agency: AGENCY,
  agent: AGENT,
  status: 'rejected',
  commissionStatus: 'none',
  grossCommission: 0,
  commission: 0,
  employeeStatus: REJECTED,
  statusHistory: history.map((status) => ({ status })),
  ...extra,
});

function stubDb(t, lead, labels = LABELS) {
  t.mock.method(Lead, 'findById', async () => lead);
  t.mock.method(Lead.prototype, 'save', async function save() { return this; });
  t.mock.method(Lead.prototype, 'populate', async function populate() { return this; });
  t.mock.method(User, 'find', () => { const c = { select: () => c, lean: async () => [] }; return c; });
  const sent = [];
  t.mock.method(Notification, 'insertMany', async (docs) => { sent.push(...docs); return docs; });
  // Stand-in for approval's lock: marks the lead so the test can see it ran.
  const recalc = t.mock.method(commissionService, 'recalcOnStatusChange', async (l) => {
    l.grossCommission = 900; l.commission = 500; l.commissionStatus = 'pending'; return l;
  });
  t.mock.method(commissionService, 'resolveCommissions', async () => ({ receivable: 300, payable: 200 }));
  t.mock.method(EmployeeStatus, 'findById', (id) => {
    const hit = Object.entries(labels).find(([, v]) => v._id === String(id));
    return { select: async () => (hit ? { _id: hit[1]._id, label: hit[0] } : null) };
  });
  t.mock.method(EmployeeStatus, 'findOne', async (q) => {
    const want = q.label instanceof RegExp ? q.label : new RegExp(`^${q.label}$`);
    const hit = Object.entries(labels).find(([text, v]) => want.test(text) && (q.isActive === undefined || q.isActive === v.isActive));
    return hit ? { _id: hit[1]._id } : null;
  });
  return { recalc, sent };
}

const undo = async (lead, user = ADMIN, body = {}) => {
  const res = fakeRes();
  await ctrl.undoRejection({ params: { id: String(lead._id) }, body, user }, res);
  return res;
};

test('rejected straight from submit: back to submitted with the "New Lead" label', async (t) => {
  const lead = rejectedLead(['rejected']);
  stubDb(t, lead);
  const res = await undo(lead);
  assert.equal(res.statusCode, 200);
  assert.equal(lead.status, 'submitted');
  assert.equal(String(lead.employeeStatus), NEW_LEAD);
  const last = lead.statusHistory[lead.statusHistory.length - 1];
  assert.equal(last.status, 'submitted');
  assert.equal(last.note, 'Rejection undone');
});

test('approved, then rejected: back to approved, commission locked again, "Approved" label', async (t) => {
  const lead = rejectedLead(['under_review', 'approved', 'rejected']);
  const { recalc } = stubDb(t, lead);
  const res = await undo(lead);
  assert.equal(res.statusCode, 200);
  assert.equal(lead.status, 'approved');
  assert.equal(recalc.mock.callCount(), 1);
  assert.equal(lead.commissionStatus, 'pending');
  assert.equal(lead.grossCommission, 900);
  assert.equal(String(lead.employeeStatus), APPROVED);
});

test('in review, then rejected: back to under_review with expected figures, commission not locked', async (t) => {
  const lead = rejectedLead(['under_review', 'rejected']);
  const { recalc } = stubDb(t, lead);
  await undo(lead);
  assert.equal(lead.status, 'under_review');
  assert.equal(recalc.mock.callCount(), 0);
  assert.equal(lead.grossCommission, 300);
  assert.equal(lead.commission, 200);
  assert.equal(lead.commissionStatus, 'none');
  assert.equal(String(lead.employeeStatus), NEW_LEAD);
});

test('rejected twice: the latest rejection decides the stage', async (t) => {
  const lead = rejectedLead(['assigned', 'rejected', 'approved', 'rejected']);
  stubDb(t, lead);
  await undo(lead);
  assert.equal(lead.status, 'approved');
});

test('note from the request is kept on the history line', async (t) => {
  const lead = rejectedLead(['rejected']);
  stubDb(t, lead);
  await undo(lead, ADMIN, { note: '  wrong lead  ' });
  assert.equal(lead.statusHistory[lead.statusHistory.length - 1].note, 'Rejection undone: wrong lead');
});

test('admins, agency and agent get a "Rejection Reverted" notification', async (t) => {
  const lead = rejectedLead(['under_review', 'approved', 'rejected']);
  const { sent } = stubDb(t, lead);
  await undo(lead);
  const titles = sent.map((n) => n.title);
  assert.ok(titles.length >= 2);
  assert.ok(titles.every((x) => x === 'Rejection Reverted'));
  const to = sent.map((n) => String(n.recipient || n.user));
  assert.ok(to.includes(AGENCY));
  assert.ok(to.includes(AGENT));
});

test("agency can't undo another agency's lead", async (t) => {
  const lead = rejectedLead(['rejected'], { agency: OTHER_AGENCY });
  stubDb(t, lead);
  const res = await undo(lead, { _id: AGENCY, role: 'agency' });
  assert.equal(res.statusCode, 403);
  assert.equal(lead.status, 'rejected');
});

test('agency can undo its own lead', async (t) => {
  const lead = rejectedLead(['rejected']);
  stubDb(t, lead);
  const res = await undo(lead, { _id: AGENCY, role: 'agency' });
  assert.equal(res.statusCode, 200);
  assert.equal(lead.status, 'submitted');
});

test('a lead that is not rejected is refused', async (t) => {
  const lead = rejectedLead(['approved'], { status: 'approved' });
  stubDb(t, lead);
  const res = await undo(lead);
  assert.equal(res.statusCode, 400);
  assert.equal(lead.status, 'approved');
});

test('a clawed-back lead is refused', async (t) => {
  const lead = rejectedLead(['rejected'], { clawedBackAt: new Date() });
  stubDb(t, lead);
  const res = await undo(lead);
  assert.equal(res.statusCode, 400);
  assert.equal(lead.status, 'rejected');
});

// statusHistory also holds milestone and label events ('cpv_done', 'employee_status', ...).
for (const extra of ['cpv_done', 'employee_status', 'loan_status']) {
  test(`approved, then "${extra}", then rejected: still back to approved`, async (t) => {
    const lead = rejectedLead(['approved', extra, 'rejected']);
    stubDb(t, lead);
    await undo(lead);
    assert.equal(lead.status, 'approved');
  });
}

for (const [what, paid] of [
  ['agent commission was paid', { commissionPaidAt: new Date() }],
  ['agency override was paid', { agencyOverridePaidAt: new Date() }],
  ['a payout was recorded', { payoutHistory: [{ amount: 100 }] }],
  ['agency payment was received', { agencyPaymentStatus: 'received' }],
]) {
  test(`refused when money moved before the rejection (${what})`, async (t) => {
    const lead = rejectedLead(['approved', 'rejected'], paid);
    stubDb(t, lead);
    const res = await undo(lead);
    assert.equal(res.statusCode, 400);
    assert.equal(lead.status, 'rejected');
    assert.equal(lead.commissionStatus, 'none');
  });
}

test('the restored approval is marked, so the clawback period keeps the first approval date', async (t) => {
  const lead = rejectedLead(['approved', 'rejected']);
  stubDb(t, lead);
  await undo(lead);
  const last = lead.statusHistory[lead.statusHistory.length - 1];
  assert.equal(last.status, 'approved');
  assert.equal(last.restored, true);
});

test('"New Lead" label switched off: still used, the lead does not keep "Rejected"', async (t) => {
  const lead = rejectedLead(['under_review', 'rejected']);
  stubDb(t, lead, { ...LABELS, 'New Lead': { _id: NEW_LEAD, isActive: false } });
  await undo(lead);
  assert.equal(String(lead.employeeStatus), NEW_LEAD);
});

test('no "New Lead" label at all: the "Rejected" label is cleared, not kept', async (t) => {
  const labels = { ...LABELS }; delete labels['New Lead'];
  const lead = rejectedLead(['under_review', 'rejected']);
  stubDb(t, lead, labels);
  await undo(lead);
  assert.equal(lead.employeeStatus, undefined);
});
