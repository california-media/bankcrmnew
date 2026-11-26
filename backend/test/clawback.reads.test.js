const test = require('node:test');
const assert = require('node:assert/strict');
const Lead = require('../models/Lead');
const User = require('../models/User');
const Clawback = require('../models/Clawback');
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
  t.mock.method(User, 'findById', () => chainOf({ _id: AGENT, clawbackDue: 400 }));
  const cbCalls = [];
  let cbFilter;
  t.mock.method(Clawback, 'find', (f) => {
    cbFilter = f;
    return chainOf([{
      _id: 'c1',
      lead: { _id: 'l1', leadNumber: 'LD-1', customerName: 'Claire Aceberos' },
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
  assert.deepEqual(cbFilter, { agent: AGENT });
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

test('myLedger: amount is debt plus lost; clawbackDue defaults to 0; deleted lead is tolerated', async (t) => {
  t.mock.method(commissionService, 'getAgentLedger', async () => ({}));
  t.mock.method(commissionService, 'getMonthlyBonus', async () => 0);
  t.mock.method(User, 'findById', () => chainOf({ _id: AGENT }));
  t.mock.method(Clawback, 'find', () => chainOf([
    { _id: 'c2', lead: null, agentDebt: 150, agentLost: 250, reason: 'r', createdAt: new Date() },
  ]));
  const res = fakeRes();
  await leadCtrl.myLedger({ user: { _id: AGENT, role: 'agent' } }, res);
  assert.equal(res.body.clawbackDue, 0);
  assert.equal(res.body.clawbacks[0].amount, 400);
  assert.equal(res.body.clawbacks[0].leadNumber, undefined);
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
  assert.deepEqual(sel('agent'), ['name email clawbackDue']);
  assert.deepEqual(sel('agencyOverrideAgency'), ['name email clawbackDue']);
  assert.deepEqual(sel('agency'), ['name email']);
});

test('admin listHolds populates agent and agencyOverrideAgency with clawbackDue, POPULATE_FIELDS untouched', async (t) => {
  const calls = [];
  t.mock.method(Lead, 'find', () => chainOf([], calls));
  const res = fakeRes();
  await leadCtrl.listHolds({ user: { role: 'admin' } }, res);
  const spec = calls.find((c) => c[0] === 'populate')[1];
  const get = (p) => spec.find((s) => s.path === p);
  assert.equal(get('agent').select, 'name email clawbackDue');
  assert.equal(get('agencyOverrideAgency').select, 'name email clawbackDue');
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

test('Owner lead list: each row carries clawback info; only an open credit card window is allowed', async (t) => {
  const calls = [];
  const card = asDoc({
    _id: 'l1', productType: 'credit_card', status: 'disbursed', agent: 'a1', commission: 400, grossCommission: 600,
    commissionStatus: 'paid', agencyPaymentStatus: 'agency_paid', cardProduct: { _id: 'c1', clawbackDays: 90 },
    statusHistory: [{ status: 'approved', changedAt: daysAgo(10) }],
  });
  const expired = asDoc({ ...card, _id: 'l2', cardProduct: { _id: 'c2', clawbackDays: 30 }, statusHistory: [{ status: 'approved', changedAt: daysAgo(40) }] });
  const loan = asDoc({ ...card, _id: 'l3', productType: 'loan', cardProduct: null });
  t.mock.method(Lead, 'find', () => chainOf([card, expired, loan], calls));
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: { _id: OWNER, role: 'agency' } }, res);
  assert.equal(res.statusCode, 200);
  const [a, b, c] = res.body;
  assert.equal(a.clawback.allowed, true);
  assert.equal(a.clawback.refund, 600);
  assert.equal(a.clawback.paidByAgency, true);
  assert.ok(a.clawback.until);
  assert.equal(b.clawback.allowed, false);
  assert.equal(c.clawback.allowed, false);
  const cardPop = calls.find((x) => x[0] === 'populate' && x[1] === 'cardProduct');
  assert.match(cardPop[2], /clawbackDays/);
  assert.match(cardPop[2], /clawbackMonths/);
});

test('Coordinator lead list: no clawback info', async (t) => {
  t.mock.method(Lead, 'find', () => chainOf([moneyLead()]));
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType: 'coordinator', agency: AGENCY } }, res);
  assert.equal(res.body[0].clawback, undefined);
});
