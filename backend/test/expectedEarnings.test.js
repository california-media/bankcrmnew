const test = require('node:test');
const assert = require('node:assert/strict');
const Lead = require('../models/Lead');
const EmployeeStatus = require('../models/EmployeeStatus');
const commissionService = require('../services/commission.service');
const leadCtrl = require('../controllers/lead.controller');

// "Expected" = the reward estimate of leads that are not approved yet. An approved lead is in
// "pending" instead, so the two boxes never count the same lead. No DB is touched.

const AGENT = 'dddddddddddddddddddddddd';
const now = new Date('2026-12-28T09:00:00Z');
const LEADS = [
  { status: 'submitted', commissionStatus: 'none', commission: 1000 },
  { status: 'under_review', commissionStatus: 'none', commission: 148.14 },
  { status: 'assigned', commission: 900 }, // older lead without a commissionStatus
  { status: 'submitted', commissionStatus: 'none' }, // no reward set on the product
  { status: 'draft', commissionStatus: 'none', commission: 5000 },
  { status: 'rejected', commissionStatus: 'none', commission: 0 },
  { status: 'approved', commissionStatus: 'pending', commission: 1200 },
  { status: 'disbursed', commissionStatus: 'pending', commission: 800 },
  { status: 'disbursed', commissionStatus: 'paid', commission: 400 },
].map((l) => ({ agent: AGENT, createdAt: now, ...l }));

const thenable = (result) => {
  const q = { then: (ok, ko) => Promise.resolve(result).then(ok, ko) };
  for (const m of ['select', 'populate', 'sort', 'lean']) q[m] = () => q;
  return q;
};

test('expectedEarnings: only leads sent in and not approved yet', () => {
  assert.equal(commissionService.expectedEarnings(LEADS), 2048.14);
  assert.equal(commissionService.expectedEarnings([]), 0);
});

test('expectedEarnings: a lead already in a payout, or clawed back, is never counted', () => {
  assert.equal(commissionService.expectedEarnings([
    { status: 'submitted', commissionStatus: 'pending', commission: 500 },
    { status: 'submitted', commissionStatus: 'none', commission: 500, clawedBackAt: now },
  ]), 0);
});

test('agent stats send expectedEarnings and leave pendingEarnings as approved leads only', async (t) => {
  t.mock.method(Lead, 'countDocuments', async () => 0);
  t.mock.method(Lead, 'find', (f) => thenable(f.commissionStatus === 'paid' ? [] : LEADS));
  t.mock.method(EmployeeStatus, 'find', () => thenable([]));
  const res = { json(b) { this.body = b; }, status(c) { this.code = c; return this; } };
  await leadCtrl.stats({ user: { _id: AGENT } }, res);
  assert.equal(res.code, undefined, res.body?.message);
  assert.equal(res.body.expectedEarnings, 2048.14);
  assert.equal(res.body.pendingEarnings, 2000);
  assert.equal(res.body.paidEarnings, 400);
});

test('agent ledger sends the expected total, without adding open leads to its rows', async (t) => {
  t.mock.method(Lead, 'find', (f) => thenable(LEADS.filter((l) => (f.status
    ? f.status.$in.includes(l.status)
    : (l.commissionStatus || 'none') !== 'none'))));
  const ledger = await commissionService.getAgentLedger(AGENT);
  assert.equal(ledger.expected, 2048.14);
  assert.equal(ledger.pending, 2000);
  assert.equal(ledger.leads.length, 3);
});

test('paid totals leave out what was taken back', async (t) => {
  const paid = [
    { agent: AGENT, status: 'disbursed', commissionStatus: 'paid', commission: 1000, commissionTakenBack: 250, commissionPaidAt: now, createdAt: now },
    { agent: AGENT, status: 'disbursed', commissionStatus: 'paid', commission: 500, holdAmount: 100, commissionPaidAt: now, createdAt: now },
  ];
  t.mock.method(Lead, 'find', () => thenable(paid));
  t.mock.method(Lead, 'countDocuments', async () => 0);
  t.mock.method(EmployeeStatus, 'find', () => thenable([]));
  assert.equal((await commissionService.getAgentLedger(AGENT)).paid, 750 + 400);
  const res = { json(b) { this.body = b; }, status(c) { this.code = c; return this; } };
  await leadCtrl.stats({ user: { _id: AGENT } }, res);
  assert.equal(res.body.paidEarnings, 750 + 500);
});
