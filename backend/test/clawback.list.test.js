const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');
const Clawback = require('../models/Clawback');
const ctrl = require('../controllers/clawback.controller');

// GET /api/clawbacks: every clawback for admin (with who lost or owes what),
// the agency's own clawbacks for an agency (its refund only, never agent money).
// No DB is touched: model statics are stubbed per test.

const ADMIN = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const AGENCY = 'bbbbbbbbbbbbbbbbbbbbbbbb';

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

const chainOf = (result, calls = []) => {
  const q = { then: (ok, ko) => Promise.resolve(result).then(ok, ko) };
  for (const m of ['select', 'populate', 'sort', 'lean', 'limit']) {
    q[m] = (...a) => { calls.push([m, ...a]); return q; };
  }
  return q;
};

const record = (over = {}) => ({
  _id: 'c1',
  createdAt: new Date('2026-12-01T09:00:00Z'),
  reason: 'Customer closed the card',
  lead: { _id: 'l1', leadNumber: 'LD-1', customerName: 'Claire Aceberos' },
  agency: { _id: AGENCY, name: 'Prime Agency' },
  agent: { _id: 'g1', name: 'Ali Agent' },
  overrideRecipient: { _id: 's1', name: 'Sara Super', companyName: 'Sara LLC', isSuperAgent: true, isSmallAgency: true },
  createdBy: AGENCY,
  grossRefunded: 1000,
  agencyPaid: true,
  agencyNetted: 150,
  agentLost: 0,
  agentHoldCancelled: 100,
  agentDebt: 400,
  overrideLost: 0,
  overrideDebt: 50,
  ...over,
});

test('admin gets every clawback newest first with the money split and stillOwed', async (t) => {
  let filter;
  const calls = [];
  t.mock.method(Clawback, 'find', (f) => { filter = f; return chainOf([record()], calls); });
  let userFilter;
  t.mock.method(User, 'find', (f) => { userFilter = f; return chainOf([{ clawbackDue: 400 }, { clawbackDue: 250 }]); });
  const res = fakeRes();
  await ctrl.list({ user: { _id: ADMIN, role: 'admin' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(filter, {});
  assert.deepEqual(calls.find((c) => c[0] === 'sort').slice(1), [{ createdAt: -1 }]);
  assert.deepEqual(userFilter, { clawbackDue: { $gt: 0 } });
  assert.deepEqual(res.body.stillOwed, { total: 650, people: 2 });
  assert.deepEqual(res.body.clawbacks, [{
    _id: 'c1',
    createdAt: new Date('2026-12-01T09:00:00Z'),
    kind: 'own',
    reason: 'Customer closed the card',
    lead: { _id: 'l1', leadNumber: 'LD-1', customerName: 'Claire Aceberos' },
    agency: { _id: AGENCY, name: 'Prime Agency' },
    agent: { _id: 'g1', name: 'Ali Agent' },
    overrideRecipient: { _id: 's1', name: 'Sara Super', companyName: 'Sara LLC', isSuperAgent: true, isSmallAgency: true },
    grossRefunded: 1000,
    agencyPaid: true,
    agencyNetted: 150,
    agencyTakenFromWallet: 0,
    agencyRefundToDebt: 0,
    agentLost: 0,
    agentHoldCancelled: 100,
    agentDebt: 400,
    overrideLost: 0,
    overrideDebt: 50,
    overrideTakenFromWallet: 0,
  }]);
});

// The agency may read its OWN clawbackDue (its own money, not D17), never anyone else's.
const stubOwnDue = (t, due) => {
  const reads = [];
  const calls = [];
  t.mock.method(User, 'findById', (id) => { reads.push(String(id)); return chainOf(due === null ? null : { _id: id, clawbackDue: due }, calls); });
  return { reads, calls };
};

test('agency gets only its own clawbacks and never agent or super agent money', async (t) => {
  let filter;
  t.mock.method(Clawback, 'find', (f) => { filter = f; return chainOf([record()]); });
  t.mock.method(User, 'find', () => { throw new Error('agency must not read debts'); });
  const own = stubOwnDue(t, 0);
  const res = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(filter, { $or: [{ agency: AGENCY }, { overrideRecipient: AGENCY }] });
  assert.equal(res.body.stillOwed, undefined);
  assert.deepEqual(own.reads, [AGENCY]);
  assert.equal(res.body.owed, 0);
  assert.deepEqual(res.body.clawbacks, [{
    _id: 'c1',
    createdAt: new Date('2026-12-01T09:00:00Z'),
    kind: 'own',
    reason: 'Customer closed the card',
    lead: { _id: 'l1', leadNumber: 'LD-1', customerName: 'Claire Aceberos' },
    agent: { name: 'Ali Agent' },
    grossRefunded: 1000,
    agencyPaid: true,
    agencyNetted: 150,
    agencyTakenFromWallet: 0,
    agencyRefundToDebt: 0,
  }]);
});

test('agency owed: its own clawbackDue, only that field read', async (t) => {
  t.mock.method(Clawback, 'find', () => chainOf([]));
  t.mock.method(User, 'find', () => { throw new Error('agency must not read debts'); });
  const own = stubOwnDue(t, 150);
  const res = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { owed: 150, clawbacks: [] });
  assert.deepEqual(own.reads, [AGENCY]);
  assert.deepEqual(own.calls.find((c) => c[0] === 'select').slice(1), ['clawbackDue']);
});

test('agency owed: 0 when its user has no clawbackDue or is gone', async (t) => {
  t.mock.method(Clawback, 'find', () => chainOf([]));
  stubOwnDue(t, null);
  const res = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, res);
  assert.equal(res.body.owed, 0);
});

test('an Account Access employee gets its agency\'s clawbacks, refund only', async (t) => {
  let filter;
  t.mock.method(Clawback, 'find', (f) => { filter = f; return chainOf([record()]); });
  t.mock.method(User, 'find', () => { throw new Error('employee must not read debts'); });
  const own = stubOwnDue(t, 75);
  const res = fakeRes();
  await ctrl.list({ user: { _id: 'eeeeeeeeeeeeeeeeeeeeeeee', role: 'employee', employeeType: 'account', agency: AGENCY } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(filter, { $or: [{ agency: AGENCY }, { overrideRecipient: AGENCY }] });
  // The agency's debt, not the employee's own user.
  assert.deepEqual(own.reads, [AGENCY]);
  assert.equal(res.body.owed, 75);
  assert.deepEqual(Object.keys(res.body.clawbacks[0]).sort(), ['_id', 'agencyNetted', 'agencyPaid', 'agencyRefundToDebt', 'agencyTakenFromWallet', 'agent', 'createdAt', 'grossRefunded', 'kind', 'lead', 'reason']);
});

test('the route lets admin, agency and Account Access through and refuses the rest', () => {
  const router = require('../routes/clawback.routes');
  const guard = router.stack[0].route.stack[1].handle;
  const run = (user) => {
    let passed = false;
    const res = fakeRes();
    guard({ user }, res, () => { passed = true; });
    return passed ? 'next' : res.statusCode;
  };
  assert.equal(run({ role: 'admin' }), 'next');
  assert.equal(run({ role: 'agency' }), 'next');
  assert.equal(run({ role: 'employee', employeeType: 'account' }), 'next');
  assert.equal(run({ role: 'employee', employeeType: 'coordinator' }), 403);
  assert.equal(run({ role: 'employee', employeeType: 'cpv' }), 403);
  assert.equal(run({ role: 'agent' }), 403);
});

test('a deleted lead, agent or super agent is tolerated; missing amounts are 0', async (t) => {
  t.mock.method(Clawback, 'find', () => chainOf([record({
    lead: null, agent: null, overrideRecipient: null, agency: null,
    agentDebt: undefined, overrideDebt: undefined, agentHoldCancelled: undefined,
  })]));
  t.mock.method(User, 'find', () => chainOf([]));
  const admin = fakeRes();
  await ctrl.list({ user: { _id: ADMIN, role: 'admin' } }, admin);
  const row = admin.body.clawbacks[0];
  assert.equal(row.lead, null);
  assert.equal(row.agent, null);
  assert.equal(row.overrideRecipient, null);
  assert.equal(row.agency, null);
  assert.equal(row.agentDebt, 0);
  assert.equal(row.overrideDebt, 0);
  assert.equal(row.agentHoldCancelled, 0);
  assert.deepEqual(admin.body.stillOwed, { total: 0, people: 0 });

  stubOwnDue(t, 0);
  const agency = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, agency);
  assert.equal(agency.body.clawbacks[0].kind, 'own', 'not a referral row just because the agency did not populate');
  assert.equal(agency.body.clawbacks[0].lead, null);
  assert.equal(agency.body.clawbacks[0].agent, null);
});

test('agencyPaid / agencyNetted: the agency\'s own money, on admin and agency rows alike', async (t) => {
  const rows = [
    record({ _id: 'c1', grossRefunded: 0, agencyPaid: false, agencyNetted: 0 }), // never paid: taken off the bill
    record({ _id: 'c2', grossRefunded: 0, agencyPaid: true, agencyNetted: 600 }), // paid, all of it kept to cover its own reward
  ];
  t.mock.method(Clawback, 'find', () => chainOf(rows));
  t.mock.method(User, 'find', () => chainOf([]));
  const admin = fakeRes();
  await ctrl.list({ user: { _id: ADMIN, role: 'admin' } }, admin);
  assert.deepEqual(admin.body.clawbacks.map((c) => [c._id, c.agencyPaid, c.agencyNetted]), [['c1', false, 0], ['c2', true, 600]]);

  stubOwnDue(t, 0);
  const agency = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, agency);
  assert.deepEqual(agency.body.clawbacks.map((c) => [c._id, c.agencyPaid, c.agencyNetted]), [['c1', false, 0], ['c2', true, 600]]);
});

test('a record written before agencyPaid / agencyNetted: paid when it had a refund, netted 0', async (t) => {
  const old = (over) => { const r = record(over); delete r.agencyPaid; delete r.agencyNetted; return r; };
  t.mock.method(Clawback, 'find', () => chainOf([old({ _id: 'c1', grossRefunded: 600 }), old({ _id: 'c2', grossRefunded: 0 })]));
  stubOwnDue(t, 0);
  const res = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, res);
  assert.deepEqual(res.body.clawbacks.map((c) => [c._id, c.agencyPaid, c.agencyNetted]), [['c1', true, 0], ['c2', false, 0]]);
});

test('a database error is a 500', async (t) => {
  t.mock.method(Clawback, 'find', () => chainOf(Promise.reject(new Error('db down'))));
  const res = fakeRes();
  await ctrl.list({ user: { _id: ADMIN, role: 'admin' } }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.message, 'db down');
});

test('agencyTakenFromWallet: what the agency\'s wallet covered at the clawback, for agency and admin', async (t) => {
  t.mock.method(Clawback, 'find', () => chainOf([record({ agencyTakenFromWallet: 70 }), record({ _id: 'c2' })]));
  stubOwnDue(t, 30);
  const res = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, res);
  assert.deepEqual(res.body.clawbacks.map((c) => c.agencyTakenFromWallet), [70, 0], 'an older record without it → 0');
  assert.equal(res.body.owed, 30, 'owed stays the agency\'s current clawbackDue');

  t.mock.method(Clawback, 'find', () => chainOf([record({ agencyTakenFromWallet: 70 })]));
  t.mock.method(User, 'find', () => chainOf([]));
  const admin = fakeRes();
  await ctrl.list({ user: { _id: ADMIN, role: 'admin' } }, admin);
  assert.equal(admin.body.clawbacks[0].agencyTakenFromWallet, 70);
});

test('overrideTakenFromWallet: admin rows only; never on an agency row; a referral agency only gets its own clawbacks', async (t) => {
  t.mock.method(Clawback, 'find', () => chainOf([record({ overrideTakenFromWallet: 30 }), record({ _id: 'c2' })]));
  t.mock.method(User, 'find', () => chainOf([]));
  const admin = fakeRes();
  await ctrl.list({ user: { _id: ADMIN, role: 'admin' } }, admin);
  assert.deepEqual(admin.body.clawbacks.map((c) => c.overrideTakenFromWallet), [30, 0], 'an older record without it → 0');

  // The clawing agency never sees another party's money (D17).
  stubOwnDue(t, 0);
  const agency = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, agency);
  for (const row of agency.body.clawbacks) {
    for (const k of ['overrideTakenFromWallet', 'overrideDebt', 'overrideLost', 'overrideRecipient']) assert.equal(k in row, false, k);
  }

  // A referral agency asks with its own id: its own clawbacks and the ones on
  // another agency's lead where it got the referral reward (fix 10, below).
  const REFERRAL = 'cccccccccccccccccccccccc';
  let filter;
  t.mock.method(Clawback, 'find', (f) => { filter = f; return chainOf([]); });
  const referral = fakeRes();
  await ctrl.list({ user: { _id: REFERRAL, role: 'agency' } }, referral);
  assert.deepEqual(filter, { $or: [{ agency: REFERRAL }, { overrideRecipient: REFERRAL }] });
  assert.deepEqual(referral.body.clawbacks, []);
});

test('agencyRefundToDebt: the part of the refund that repaid old debt, on agency and admin rows (0 on older records)', async (t) => {
  t.mock.method(Clawback, 'find', () => chainOf([record({ agencyRefundToDebt: 250 }), record({ _id: 'c2' })]));
  stubOwnDue(t, 0);
  const res = fakeRes();
  await ctrl.list({ user: { _id: AGENCY, role: 'agency' } }, res);
  assert.deepEqual(res.body.clawbacks.map((c) => [c.kind, c.agencyRefundToDebt]), [['own', 250], ['own', 0]]);

  t.mock.method(User, 'find', () => chainOf([]));
  const admin = fakeRes();
  await ctrl.list({ user: { _id: ADMIN, role: 'admin' } }, admin);
  assert.deepEqual(admin.body.clawbacks.map((c) => [c.kind, c.agencyRefundToDebt]), [['own', 250], ['own', 0]]);
});

test('a referral agency sees the clawback of another agency\'s lead as a referral row: only its own part, no lead _id', async (t) => {
  const REFERRAL = 'cccccccccccccccccccccccc';
  t.mock.method(Clawback, 'find', () => chainOf([
    // Another agency (AGENCY) clawed back its lead; REFERRAL had been paid 50 on it, 30 came out of its wallet.
    record({
      _id: 'c9',
      overrideRecipient: { _id: REFERRAL, name: 'Referral Agency' },
      overrideLost: 0,
      overrideDebt: 50,
      overrideTakenFromWallet: 30,
      agencyRefundToDebt: 200,
      agencyTakenFromWallet: 10,
    }),
    // Its own clawback.
    record({ _id: 'c8', agency: { _id: REFERRAL, name: 'Referral Agency' }, overrideRecipient: null, grossRefunded: 700 }),
  ]));
  t.mock.method(User, 'find', () => { throw new Error('agency must not read debts'); });
  stubOwnDue(t, 20);
  const res = fakeRes();
  await ctrl.list({ user: { _id: REFERRAL, role: 'agency' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.owed, 20, 'its own clawbackDue (the 20 its wallet did not cover)');
  const [referral, own] = res.body.clawbacks;
  assert.deepEqual(referral, {
    _id: 'c9',
    createdAt: new Date('2026-12-01T09:00:00Z'),
    kind: 'referral',
    reason: 'Customer closed the card',
    lead: { leadNumber: 'LD-1', customerName: 'Claire Aceberos' },
    referralLost: 0,
    referralOwed: 50,
    referralTakenFromWallet: 30,
  });
  assert.equal(own.kind, 'own');
  assert.equal(own.grossRefunded, 700);

  // A pending reward it will not get, from an older record without the wallet field.
  t.mock.method(Clawback, 'find', () => chainOf([record({
    overrideRecipient: { _id: REFERRAL }, overrideLost: 80, overrideDebt: undefined, lead: null,
  })]));
  const lost = fakeRes();
  await ctrl.list({ user: { _id: REFERRAL, role: 'agency' } }, lost);
  assert.deepEqual(
    [lost.body.clawbacks[0].lead, lost.body.clawbacks[0].referralLost, lost.body.clawbacks[0].referralOwed, lost.body.clawbacks[0].referralTakenFromWallet],
    [null, 80, 0, 0],
  );
});
