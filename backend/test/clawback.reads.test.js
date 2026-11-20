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
