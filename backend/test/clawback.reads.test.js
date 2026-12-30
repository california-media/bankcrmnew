const test = require('node:test');
const assert = require('node:assert/strict');
const Lead = require('../models/Lead');
const User = require('../models/User');
const Clawback = require('../models/Clawback');
const Invoice = require('../models/Invoice');
const commissionService = require('../services/commission.service');
const leadCtrl = require('../controllers/lead.controller');
const superCtrl = require('../controllers/superAgent.controller');

// Clawback debt on the agent ledger, the super agent earnings and the admin lead lists.
// No DB is touched: model statics are stubbed per test.

const AGENT = 'dddddddddddddddddddddddd';
const SUPER = 'ffffffffffffffffffffffff';

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

// Chainable query stub: every builder method returns itself and the chain is awaitable.
const chainOf = (result, calls = []) => {
  const q = { then: (ok, ko) => Promise.resolve(result).then(ok, ko) };
  for (const m of ['select', 'populate', 'sort', 'lean', 'limit']) {
    q[m] = (...a) => { calls.push([m, ...a]); return q; };
  }
  return q;
};

test('myLedger adds clawbackDue and the newest-first clawbacks rows', async (t) => {
  t.mock.method(commissionService, 'getAgentLedger', async () => ({ totals: { paid: 10 } }));
  t.mock.method(commissionService, 'getMonthlyBonus', async () => 0);
  t.mock.method(Lead, 'find', () => chainOf([]));
  t.mock.method(User, 'findById', () => chainOf({ _id: AGENT, clawbackDue: 400 }));
  const cbCalls = [];
  let cbFilter;
  t.mock.method(Clawback, 'find', (f) => {
    cbFilter = f;
    return chainOf([{
      _id: 'c1',
      lead: { _id: 'l1', leadNumber: 'LD-1', customerName: 'Claire Aceberos' },
      agent: AGENT,
      agentDebt: 400,
      agentLost: 0,
      reason: 'Customer closed the card',
      createdAt: new Date('2026-10-15T10:00:00Z'),
    }], cbCalls);
  });
  const res = fakeRes();
  await leadCtrl.myLedger({ user: { _id: AGENT, role: 'agent' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.totals.paid, 10);
  assert.equal(res.body.clawbackDue, 400);
  assert.deepEqual(cbFilter, { $or: [{ agent: AGENT }, { overrideRecipient: AGENT }] });
  assert.deepEqual(cbCalls.find((c) => c[0] === 'sort').slice(1), [{ createdAt: -1 }]);
  assert.deepEqual(cbCalls.find((c) => c[0] === 'populate').slice(1), ['lead', 'leadNumber customerName']);
  assert.deepEqual(res.body.clawbacks, [{
    _id: 'c1',
    leadNumber: 'LD-1',
    customerName: 'Claire Aceberos',
    amount: 400,
    reason: 'Customer closed the card',
    createdAt: new Date('2026-10-15T10:00:00Z'),
  }]);
});

test('myLedger: amount is debt plus lost plus the cancelled hold; clawbackDue defaults to 0; deleted lead is tolerated', async (t) => {
  t.mock.method(commissionService, 'getAgentLedger', async () => ({}));
  t.mock.method(commissionService, 'getMonthlyBonus', async () => 0);
  t.mock.method(Lead, 'find', () => chainOf([]));
  t.mock.method(User, 'findById', () => chainOf({ _id: AGENT }));
  t.mock.method(Clawback, 'find', () => chainOf([
    { _id: 'c2', lead: null, agent: AGENT, agentDebt: 150, agentLost: 250, reason: 'r', createdAt: new Date() },
    { _id: 'c3', lead: null, agent: AGENT, agentDebt: 300, agentLost: 0, agentHoldCancelled: 100, reason: 'r', createdAt: new Date() },
  ]));
  const res = fakeRes();
  await leadCtrl.myLedger({ user: { _id: AGENT, role: 'agent' } }, res);
  assert.equal(res.body.clawbackDue, 0);
  assert.equal(res.body.clawbacks[0].amount, 400);
  assert.equal(res.body.clawbacks[1].amount, 400);
  assert.equal(res.body.clawbacks[0].leadNumber, undefined);
});

test('myLedger: a reward that was all on hold shows the held amount, not AED 0', async (t) => {
  t.mock.method(commissionService, 'getAgentLedger', async () => ({}));
  t.mock.method(commissionService, 'getMonthlyBonus', async () => 0);
  t.mock.method(Lead, 'find', () => chainOf([]));
  t.mock.method(User, 'findById', () => chainOf({ _id: AGENT, clawbackDue: 0 }));
  t.mock.method(Clawback, 'find', () => chainOf([
    { _id: 'c4', lead: { _id: 'l4', leadNumber: 'LD-4', customerName: 'Held' }, agent: AGENT, agentDebt: 0, agentLost: 0, agentHoldCancelled: 400, reason: 'r', createdAt: new Date() },
  ]));
  const res = fakeRes();
  await leadCtrl.myLedger({ user: { _id: AGENT, role: 'agent' } }, res);
  assert.equal(res.body.clawbacks[0].amount, 400);
});

test('myLedger: money taken back on a rejected or smaller lead is listed with the clawbacks, newest first', async (t) => {
  t.mock.method(commissionService, 'getAgentLedger', async () => ({}));
  t.mock.method(commissionService, 'getMonthlyBonus', async () => 0);
  t.mock.method(Lead, 'find', () => chainOf([]));
  t.mock.method(User, 'findById', () => chainOf({ _id: AGENT, clawbackDue: 1500 }));
  t.mock.method(Clawback, 'find', () => chainOf([
    { _id: 'c1', lead: { leadNumber: 'LD-1', customerName: 'Card' }, agent: AGENT, agentDebt: 400, reason: 'Card closed', createdAt: new Date('2026-12-10') },
  ]));
  let filter;
  t.mock.method(Lead, 'find', (f) => {
    filter = f;
    return chainOf([
      { _id: 'l2', leadNumber: 'LD-2', customerName: 'Own', status: 'rejected', agent: AGENT, smallAgency: AGENT, agencyOverrideAgency: null, commissionTakenBack: 1000, slabBonus: { takenBack: 100.5 },
        statusHistory: [{ status: 'rejected', changedAt: new Date('2026-12-20') }], updatedAt: new Date('2026-12-28') },
      // The agent's part is not this person's money.
      { _id: 'l3', leadNumber: 'LD-3', customerName: 'Sub', status: 'approved', agent: SUPER, smallAgency: null, agencyOverrideAgency: AGENT, commissionTakenBack: 999, agencyOverrideTakenBack: 250,
        statusHistory: [{ status: 'approved', changedAt: new Date('2026-12-01') }], updatedAt: new Date('2026-12-05') },
      // A card of a paid slab bonus, clawed back later.
      { _id: 'l4', leadNumber: 'LD-4', customerName: 'Slab', status: 'disbursed', agent: SUPER, smallAgency: AGENT, agencyOverrideAgency: null, slabBonus: { takenBack: 100 },
        clawedBackAt: new Date('2026-12-15'), statusHistory: [], updatedAt: new Date('2026-12-28') },
    ]);
  });
  const res = fakeRes();
  await leadCtrl.myLedger({ user: { _id: AGENT, role: 'agent' } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(filter.$or, [
    { agent: AGENT, commissionTakenBack: { $gt: 0 } },
    { agencyOverrideAgency: AGENT, agencyOverrideTakenBack: { $gt: 0 } },
    { smallAgency: AGENT, 'slabBonus.takenBack': { $gt: 0 } },
  ]);
  assert.deepEqual(res.body.clawbacks.map((c) => [c.leadNumber, c.customerName, c.amount, c.reason]), [
    ['LD-2', 'Own', 1100.5, 'Lead rejected'],
    ['LD-4', 'Slab', 100, 'Lead clawed back'],
    ['LD-1', 'Card', 400, 'Card closed'],
    ['LD-3', 'Sub', 250, 'Loan amount changed'],
  ]);
  assert.equal(new Set(res.body.clawbacks.map((c) => c._id)).size, 4);
});

test('partner earnings: what was taken back is shown and not counted as paid', async (t) => {
  t.mock.method(Lead, 'find', () => chainOf([
    { _id: 'a', status: 'approved', agencyOverrideStatus: 'paid', agencyOverrideAmount: 1000, agencyOverrideTakenBack: 400 },
    { _id: 'b', status: 'rejected', agencyOverrideStatus: 'clawed_back', agencyOverrideAmount: 300, agencyOverrideTakenBack: 300 },
    { _id: 'c', status: 'approved', agencyOverrideStatus: 'pending', agencyOverrideAmount: 50 },
  ]));
  t.mock.method(User, 'findById', () => chainOf({ _id: SUPER }));
  const res = fakeRes();
  await superCtrl.earnings({ user: { _id: SUPER, isSuperAgent: true } }, res);
  assert.deepEqual([res.body.pending, res.body.paid, res.body.total], [50, 600, 650]);
  assert.deepEqual(res.body.leads.map((l) => l.takenBack), [400, 300, 0]);
});

test('super agent earnings include their own clawbackDue', async (t) => {
  t.mock.method(Lead, 'find', () => chainOf([]));
  t.mock.method(User, 'findById', () => chainOf({ _id: SUPER, clawbackDue: 75 }));
  const res = fakeRes();
  await superCtrl.earnings({ user: { _id: SUPER, isSuperAgent: true } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.clawbackDue, 75);
  assert.equal(res.body.total, 0);
});

test('partner earnings: a lead not approved yet is not listed, also when its share is worked out already', async (t) => {
  const row = (leadNumber, status, agencyOverrideStatus) => ({ _id: leadNumber, leadNumber, status, agencyOverrideStatus, agencyOverrideAmount: 20 });
  t.mock.method(Lead, 'find', () => chainOf([
    row('waiting', 'submitted', 'none'), row('draft', 'draft', 'none'), row('approved', 'approved', 'pending'), row('paid', 'disbursed', 'paid'), row('rejected', 'rejected', 'none'),
    row('back-but-paid', 'submitted', 'paid')]));
  t.mock.method(User, 'findById', () => chainOf({ _id: SUPER }));
  const res = fakeRes();
  await superCtrl.earnings({ user: { _id: SUPER, isSuperAgent: true } }, res);
  assert.deepEqual(res.body.leads.map((l) => l._id), ['approved', 'paid', 'rejected', 'back-but-paid']);
  assert.deepEqual([res.body.pending, res.body.paid], [20, 40]);
});

test('super agent earnings: clawbackDue defaults to 0', async (t) => {
  t.mock.method(Lead, 'find', () => chainOf([]));
  t.mock.method(User, 'findById', () => chainOf({ _id: SUPER }));
  const res = fakeRes();
  await superCtrl.earnings({ user: { _id: SUPER, isSuperAgent: true } }, res);
  assert.equal(res.body.clawbackDue, 0);
});

test('admin listAll populates agent and agencyOverrideAgency with clawbackDue', async (t) => {
  const calls = [];
  t.mock.method(Lead, 'find', () => chainOf([], calls));
  const res = fakeRes();
  await leadCtrl.listAll({ user: { role: 'admin' } }, res);
  const sel = (path) => calls.filter((c) => c[0] === 'populate' && c[1] === path).map((c) => c[2]);
  assert.deepEqual(sel('agent'), ['name email companyName isSuperAgent isSmallAgency clawbackDue']);
  assert.deepEqual(sel('agencyOverrideAgency'), ['name email companyName isSuperAgent isSmallAgency clawbackDue']);
  assert.deepEqual(sel('agency'), ['name email']);
});

test('admin listHolds populates agent and agencyOverrideAgency with clawbackDue, POPULATE_FIELDS untouched', async (t) => {
  const calls = [];
  t.mock.method(Lead, 'find', () => chainOf([], calls));
  const res = fakeRes();
  await leadCtrl.listHolds({ user: { role: 'admin' } }, res);
  const spec = calls.find((c) => c[0] === 'populate')[1];
  const get = (p) => spec.find((s) => s.path === p);
  assert.equal(get('agent').select, 'name email companyName isSuperAgent isSmallAgency clawbackDue');
  assert.equal(get('agencyOverrideAgency').select, 'name email companyName isSuperAgent isSmallAgency clawbackDue');
  assert.equal(get('agency').select, 'name email');
  assert.equal(spec.length, leadCtrl.POPULATE_FIELDS.length);
  assert.equal(leadCtrl.POPULATE_FIELDS.find((s) => s.path === 'agent').select, 'name email');
  assert.equal(leadCtrl.POPULATE_FIELDS.find((s) => s.path === 'agencyOverrideAgency').select, 'name email');
});

// ── Redaction of the new agent-money fields ──────────────────────────
// holdClawbackDeducted / agencyOverrideClawbackDeducted are reward money: hidden
// wherever the agent's commission is hidden (super agent on a sub-agent's lead,
// Coordinator list, CPV/Sales list, every non-Account employee on getOne).

const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const CLAW_MONEY = ['holdClawbackDeducted', 'agencyOverrideClawbackDeducted', 'payoutHistory', 'commission'];

const moneyLead = () => {
  const fields = {
    _id: '5aaaaaaaaaaaaaaaaaaaaaa1',
    customerName: 'Claire',
    agency: AGENCY,
    agent: { _id: AGENT, name: 'Sub' },
    commission: 400,
    commissionStatus: 'paid',
    holdAmount: 0,
    holdClawbackDeducted: 150,
    agencyOverrideAmount: 50,
    agencyOverrideStatus: 'paid',
    agencyOverrideClawbackDeducted: 20,
    payoutHistory: [{ amount: 100, clawbackDeducted: 300 }],
  };
  return { ...fields, toObject: () => JSON.parse(JSON.stringify(fields)) };
};

const assertNoClawMoney = (out, who) => {
  for (const k of CLAW_MONEY) assert.equal(k in out, false, `${who}: ${k}`);
};

test('super agent on a sub-agent lead: no hold / override clawback deductions', () => {
  const out = superCtrl.redactForSuperAgent(moneyLead());
  assertNoClawMoney(out, 'super agent');
  assert.equal(out.myCommission, 50);
});

test('Coordinator lead list: no clawback deductions', async (t) => {
  t.mock.method(Lead, 'find', () => chainOf([moneyLead()]));
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType: 'coordinator', agency: AGENCY } }, res);
  assert.equal(res.body.length, 1);
  assertNoClawMoney(res.body[0], 'coordinator list');
});

test('CPV / Sales assigned list: no clawback deductions', async (t) => {
  t.mock.method(Lead, 'find', () => chainOf([moneyLead()]));
  const res = fakeRes();
  await leadCtrl.listAssigned({ user: { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType: 'cpv', agency: AGENCY } }, res);
  assert.equal(res.body.length, 1);
  assertNoClawMoney(res.body[0], 'assigned list');
});

test('getOne: Coordinator / CPV / Sales get no clawback deductions; Account Access keeps them', async (t) => {
  for (const employeeType of ['coordinator', 'cpv', 'sales']) {
    t.mock.method(Lead, 'findOne', () => chainOf(moneyLead()));
    const res = fakeRes();
    await leadCtrl.getOne({ user: { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType, agency: AGENCY }, params: { id: '5aaaaaaaaaaaaaaaaaaaaaa1' } }, res);
    assert.equal(res.statusCode, 200);
    assertNoClawMoney(res.body, employeeType);
  }
  t.mock.method(Lead, 'findOne', () => chainOf(moneyLead()));
  const res = fakeRes();
  await leadCtrl.getOne({ user: { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType: 'account', agency: AGENCY }, params: { id: '5aaaaaaaaaaaaaaaaaaaaaa1' } }, res);
  assert.equal(res.body.holdClawbackDeducted, 150);
  assert.equal(res.body.agencyOverrideClawbackDeducted, 20);
});

// Lead Queue Clawback action (2026-11-26): the owner's list carries the same `clawback` info as getOne.
const OWNER = 'cccccccccccccccccccccccc';
const asDoc = (o) => ({ ...o, toObject: () => ({ ...o }) });
const daysAgo = (n) => new Date(Date.now() - n * 86400000);
// The owner's list also reads the paid invoices holding its leads and its wallet balance.
const stubOwnerContext = (t, { paidInvoices = [], bucketBalance = 0 } = {}) => {
  const seen = { invoiceFind: [], userReads: [] };
  t.mock.method(Invoice, 'find', (f) => { seen.invoiceFind.push(f); return chainOf(paidInvoices); });
  t.mock.method(User, 'findById', (id) => { seen.userReads.push(String(id)); return chainOf({ _id: id, bucketBalance }); });
  return seen;
};

test('Owner lead list: each row carries clawback info; only an open credit card window is allowed', async (t) => {
  const calls = [];
  const card = asDoc({
    _id: 'l1', productType: 'credit_card', status: 'disbursed', agent: 'a1', commission: 400, grossCommission: 600,
    commissionStatus: 'paid', agencyPaymentStatus: 'received', cardProduct: { _id: 'c1', clawbackDays: 90 },
    statusHistory: [{ status: 'approved', changedAt: daysAgo(10) }],
  });
  const expired = asDoc({ ...card, _id: 'l2', cardProduct: { _id: 'c2', clawbackDays: 30 }, statusHistory: [{ status: 'approved', changedAt: daysAgo(40) }] });
  const loan = asDoc({ ...card, _id: 'l3', productType: 'loan', cardProduct: null });
  t.mock.method(Lead, 'find', () => chainOf([card, expired, loan], calls));
  const ctx = stubOwnerContext(t);
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: { _id: OWNER, role: 'agency' } }, res);
  assert.equal(res.statusCode, 200);
  const [a, b, c] = res.body;
  assert.equal(a.clawback.allowed, true);
  assert.equal(a.clawback.refund, 600);
  assert.equal(a.clawback.paidByAgency, true);
  assert.ok(a.clawback.until);
  assert.equal('reason' in a.clawback, false);
  assert.equal(b.clawback.allowed, false);
  assert.equal(b.clawback.reason, 'The clawback period for this lead has ended');
  assert.equal(c.clawback.allowed, false);
  assert.equal('reason' in c.clawback, false, 'a loan lead gets no reason note');
  // One invoice query and one wallet read for the whole list.
  assert.equal(ctx.invoiceFind.length, 1);
  assert.deepEqual(ctx.invoiceFind[0].$or[0].lead.$in, ['l1', 'l2', 'l3']);
  assert.deepEqual(ctx.userReads, [OWNER]);
  const cardPop = calls.find((x) => x[0] === 'populate' && x[1] === 'cardProduct');
  assert.match(cardPop[2], /clawbackDays/);
  assert.match(cardPop[2], /clawbackMonths/);
});

test('Owner lead list: a lead whose payment awaits admin confirmation (agency_paid) is not allowed yet', async (t) => {
  const awaiting = asDoc({
    _id: 'l5', productType: 'credit_card', status: 'approved', agent: 'a1', commission: 400, grossCommission: 600,
    commissionStatus: 'pending', agencyPaymentStatus: 'agency_paid', cardProduct: { _id: 'c1', clawbackDays: 90 },
    statusHistory: [{ status: 'approved', changedAt: daysAgo(10) }],
  });
  t.mock.method(Lead, 'find', () => chainOf([awaiting]));
  stubOwnerContext(t);
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: { _id: OWNER, role: 'agency' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].clawback.allowed, false);
  assert.ok(res.body[0].clawback.until, 'the window end is still given');
  assert.equal(res.body[0].clawback.paidByAgency, true);
  assert.equal(res.body[0].clawback.reason, 'Wait until admin confirms your payment for this lead');
});

test('Owner lead list: agency_paid on a paid invoice is allowed (the invoice is the confirmation); not on one still waits', async (t) => {
  const base = {
    productType: 'credit_card', status: 'approved', agent: 'a1', commission: 400, grossCommission: 600,
    commissionStatus: 'pending', agencyPaymentStatus: 'agency_paid', cardProduct: { _id: 'c1', clawbackDays: 90 },
    statusHistory: [{ status: 'approved', changedAt: daysAgo(10) }],
  };
  t.mock.method(Lead, 'find', () => chainOf([asDoc({ ...base, _id: 'l9' }), asDoc({ ...base, _id: 'l10' })]));
  stubOwnerContext(t, { paidInvoices: [{ lead: 'l9' }] });
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: { _id: OWNER, role: 'agency' } }, res);
  const [onInvoice, waiting] = res.body.map((r) => r.clawback);
  assert.deepEqual([onInvoice.allowed, onInvoice.paidByAgency, onInvoice.refund, 'reason' in onInvoice], [true, true, 600, false]);
  assert.deepEqual([waiting.allowed, waiting.reason], [false, 'Wait until admin confirms your payment for this lead']);
});

test('Owner lead list: a pending lead on a paid invoice is previewed as paid; wallet cover per row', async (t) => {
  const base = {
    productType: 'credit_card', status: 'approved', agent: OWNER, commission: 700, grossCommission: 600,
    commissionStatus: 'paid', cardProduct: { _id: 'c1', clawbackDays: 90 },
    statusHistory: [{ status: 'approved', changedAt: daysAgo(10) }],
  };
  const onInvoice = asDoc({ ...base, _id: 'l7', agencyPaymentStatus: 'pending' });
  const notOnInvoice = asDoc({ ...base, _id: 'l8', agencyPaymentStatus: 'pending' });
  t.mock.method(Lead, 'find', () => chainOf([onInvoice, notOnInvoice]));
  stubOwnerContext(t, { paidInvoices: [{ leads: ['l7', 'other'] }], bucketBalance: 250 });
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: { _id: OWNER, role: 'agency' } }, res);
  const [a, b] = res.body.map((r) => r.clawback);
  // On the paid invoice: refund 600 − its 700 reward → refund 0, netted 600, owes 100, all covered by the wallet.
  assert.deepEqual([a.paidByAgency, a.refund, a.netted, a.fromWallet, a.owe], [true, 0, 600, 100, 0]);
  // Not invoiced, unpaid: nothing to net, the whole 700 owed; the wallet covers 250.
  assert.deepEqual([b.paidByAgency, b.refund, b.netted, b.fromWallet, b.owe], [false, 0, 0, 250, 450]);
});

test('Coordinator lead list: no clawback info', async (t) => {
  t.mock.method(Lead, 'find', () => chainOf([moneyLead()]));
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType: 'coordinator', agency: AGENCY } }, res);
  assert.equal(res.body[0].clawback, undefined);
});

test("myLedger: a partner sees the share it lost on a clawed-back card of its agent, and only its own part", async (t) => {
  t.mock.method(commissionService, 'getAgentLedger', async () => ({}));
  t.mock.method(commissionService, 'getMonthlyBonus', async () => 0);
  t.mock.method(Lead, 'find', () => chainOf([]));
  t.mock.method(User, 'findById', () => chainOf({ _id: SUPER, clawbackDue: 490 }));
  let filter;
  t.mock.method(Clawback, 'find', (f) => {
    filter = f;
    return chainOf([
      { _id: 'c1', lead: { leadNumber: 'LD-1', customerName: 'Paid share' }, agent: AGENT, agentDebt: 120, overrideRecipient: SUPER, overrideDebt: 490, reason: 'Card closed', createdAt: new Date('2026-12-12') },
      { _id: 'c2', lead: { leadNumber: 'LD-2', customerName: 'Open share' }, agent: AGENT, agentLost: 60, overrideRecipient: SUPER, overrideLost: 40, reason: 'r', createdAt: new Date('2026-12-11') },
      { _id: 'c3', lead: { leadNumber: 'LD-3', customerName: 'Own lead' }, agent: SUPER, agentDebt: 700, overrideRecipient: null, reason: 'r', createdAt: new Date('2026-12-10') },
      { _id: 'c4', lead: { leadNumber: 'LD-4', customerName: 'No share' }, agent: AGENT, agentDebt: 50, overrideRecipient: SUPER, reason: 'r', createdAt: new Date('2026-12-09') },
    ]);
  });
  const res = fakeRes();
  await leadCtrl.myLedger({ user: { _id: SUPER, role: 'agent' } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(filter, { $or: [{ agent: SUPER }, { overrideRecipient: SUPER }] });
  assert.deepEqual(res.body.clawbacks.map((c) => [c.leadNumber, c.amount, c.reason]), [['LD-1', 490, 'Card closed'], ['LD-2', 40, 'r'], ['LD-3', 700, 'r']]);
});

test("the list of a partner's agents' leads has the consent label, so a refused client does not look like a new lead", async (t) => {
  const calls = [];
  const lead = { _id: 'a', customerName: 'Sara', status: 'submitted', consentStatus: { _id: 'c', label: 'Consent Rejected', color: 'red' } };
  t.mock.method(Lead, 'find', () => chainOf([lead], calls));
  const res = fakeRes();
  await superCtrl.subAgentLeads({ user: { _id: SUPER, isSuperAgent: true } }, res);
  assert.ok(calls.some(([method, field, select]) => method === 'populate' && field === 'consentStatus' && /label/.test(select)));
  assert.equal(res.body[0].consentStatus.label, 'Consent Rejected');
});

test('partner earnings: a share that repaid a debt says how much of it did', async (t) => {
  const calls = [];
  t.mock.method(Lead, 'find', () => chainOf([
    { _id: 'a', status: 'disbursed', agencyOverrideStatus: 'paid', agencyOverrideAmount: 1000, agencyOverrideClawbackDeducted: 600 },
    { _id: 'b', status: 'disbursed', agencyOverrideStatus: 'paid', agencyOverrideAmount: 50 },
  ], calls));
  t.mock.method(User, 'findById', () => chainOf({ _id: SUPER }));
  const res = fakeRes();
  await superCtrl.earnings({ user: { _id: SUPER, isSuperAgent: true } }, res);
  assert.ok(calls.some(([m, fields]) => m === 'select' && /agencyOverrideClawbackDeducted/.test(fields)));
  assert.deepEqual(res.body.leads.map((l) => [l.amount, l.clawbackDeducted]), [[1000, 600], [50, 0]]);
  assert.equal(res.body.paid, 1050, 'the debt itself is a line of its own');
});
