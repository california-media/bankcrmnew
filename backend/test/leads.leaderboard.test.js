const test = require('node:test');
const assert = require('node:assert/strict');
const Lead = require('../models/Lead');
const User = require('../models/User');
const EmployeeStatus = require('../models/EmployeeStatus');
const CoinTransaction = require('../models/CoinTransaction');
const ctrl = require('../controllers/lead.controller');

// Model statics are stubbed per test (t.mock.method restores them); no DB is touched.
const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const chain = (docs) => { const c = { select: () => c, lean: async () => docs }; return c; };
test.beforeEach(() => ctrl._clearLeaderboardCache());

function stubBoard(t, rows, agents, coins = [], olderUnlisted = 0) {
  const seen = { aggregates: 0 };
  t.mock.method(Lead, 'aggregate', async (p) => { seen.aggregates += 1; seen.pipeline = p; return rows.map(([id, closed, lastClosedAt]) => ({ _id: id, closed, lastClosedAt })); });
  t.mock.method(User, 'countDocuments', async (f) => { seen.countFilter = f; return olderUnlisted; });
  t.mock.method(CoinTransaction, 'aggregate', async (p) => { seen.coinPipeline = p; return coins.map(([id, n]) => ({ _id: id, coins: n })); });
  t.mock.method(User, 'find', (f) => { seen.userFilter = f; return chain(agents.filter((a) => f._id.$in.includes(a._id))); });
  return seen;
}
const board = async (me) => { const res = fakeRes(); await ctrl.leaderboard({ user: me }, res); return res; };
const ME = { _id: 'me', name: 'Sara Ali Hassan' };

test('leaderboard: unique ranks, masked names, real name for me, Dubai month', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T21:00:00Z') }); // 1 Nov in Dubai
  const seen = stubBoard(t, [['a1', 5], ['a2', 5], ['me', 3], ['a3', 7], ['gone', 9]], [
    { _id: 'a1', name: 'Omar Rashid' }, { _id: 'a2', name: 'Aisha Khan' }, { _id: 'me', name: 'Sara Ali Hassan' }, { _id: 'a3', name: 'Lina' },
  ]);
  const res = await board(ME);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    month: '2026-11',
    me: { rank: 4, closed: 3, coins: 0, name: 'Sara Ali Hassan' },
    top: [
      { rank: 1, name: 'Lina', closed: 7, isMe: false },
      // Same closes and coins: still two ranks (older account first).
      { rank: 2, name: 'Omar R.', closed: 5, isMe: false },
      { rank: 3, name: 'Aisha K.', closed: 5, isMe: false },
      { rank: 4, name: 'Sara Ali Hassan', closed: 3, coins: 0, isMe: true },
    ],
  });
  assert.deepEqual(seen.pipeline[0].$match, {
    productType: { $in: ['credit_card', 'loan', 'account'] },
    status: 'disbursed',
    statusHistory: { $elemMatch: { status: 'disbursed', changedAt: { $gte: new Date('2026-10-31T20:00:00Z'), $lt: new Date('2026-11-30T20:00:00Z') } } },
    agent: { $ne: null },
    clawedBackAt: null, // a clawed-back lead is not a close
  });
  // Each lead's close time is its first disbursal inside the month; the agent's reach time is the latest of those.
  const cond = seen.pipeline[1].$project.closedAt.$min.$map.input.$filter.cond.$and;
  assert.deepEqual(cond, [
    { $eq: ['$$h.status', 'disbursed'] },
    { $gte: ['$$h.changedAt', new Date('2026-10-31T20:00:00Z')] },
    { $lt: ['$$h.changedAt', new Date('2026-11-30T20:00:00Z')] },
  ]);
  assert.deepEqual(seen.pipeline[2].$group, { _id: '$agent', closed: { $sum: 1 }, lastClosedAt: { $max: '$closedAt' } });
  // Inactive / non-agent users drop out through the User filter.
  assert.equal(seen.userFilter.role, 'agent');
  assert.equal(seen.userFilter.isActive, true);
});

test('leaderboard: full ties never share a rank; every caller sees the same order; top is capped at 10', async (t) => {
  const others = Array.from({ length: 12 }, (_, i) => ({ _id: `a${String(i).padStart(2, '0')}`, name: `Agent ${String.fromCharCode(65 + i)}x` }));
  stubBoard(t, [['me', 4], ...others.map((a) => [a._id, 4])], [...others, { _id: 'me', name: ME.name }]);
  const res = await board(ME);
  assert.equal(res.body.top.length, 10);
  assert.deepEqual(res.body.top.map((r) => r.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(res.body.top[0], { rank: 1, name: 'Agent A.', closed: 4, isMe: false });
  // 'me' is the newest account here, so last of the 13 tied agents (not first just because it is the caller).
  assert.deepEqual(res.body.me, { rank: 13, closed: 4, coins: 0, name: 'Sara Ali Hassan' });
  const other = await board({ _id: 'a00', name: 'Agent Ax' });
  assert.deepEqual(other.body.me.rank, 1);
  assert.deepEqual(other.body.top.map((r) => r.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('leaderboard: same closes and coins -> whoever reached the count first this month ranks higher', async (t) => {
  const early = new Date('2026-11-03T09:00:00Z');
  const late = new Date('2026-11-09T09:00:00Z');
  stubBoard(
    t,
    [['a1', 2, late], ['a2', 2, early], ['me', 2, late]],
    [{ _id: 'a1', name: 'Omar Rashid' }, { _id: 'a2', name: 'Aisha Khan' }, { _id: 'me', name: ME.name }],
    [['a1', 40], ['a2', 40], ['me', 40]],
  );
  const res = await board(ME);
  assert.deepEqual(res.body.top.map((r) => [r.rank, r.name]), [
    [1, 'Aisha K.'], // reached 2 closes first
    [2, 'Omar R.'], // same time as me: older account
    [3, 'Sara Ali Hassan'],
  ]);
  assert.equal(res.body.me.rank, 3);
});

test('leaderboard: no closes for me -> ranked after everyone with more; empty month -> #1 with nothing listed', async (t) => {
  const seen = stubBoard(t, [['a1', 2], ['a2', 1]], [{ _id: 'a1', name: 'Omar Rashid' }, { _id: 'a2', name: 'Maya Sharma Khan' }]);
  let res = await board(ME);
  assert.deepEqual(res.body.me, { rank: 3, closed: 0, coins: 0, name: 'Sara Ali Hassan' });
  assert.deepEqual(res.body.top.map((r) => r.name), ['Omar R.', 'Maya K.']);
  // Unlisted agents get their own rank too: older unlisted active agents go first.
  assert.deepEqual(seen.countFilter, { role: 'agent', isActive: true, _id: { $lt: 'me', $nin: ['a1', 'a2'] } });
  t.mock.restoreAll();
  ctrl._clearLeaderboardCache();
  stubBoard(t, [], []);
  res = await board(ME);
  assert.deepEqual(res.body.me, { rank: 1, closed: 0, coins: 0, name: 'Sara Ali Hassan' });
  assert.deepEqual(res.body.top, []);
  t.mock.restoreAll();
  ctrl._clearLeaderboardCache();
  stubBoard(t, [['a1', 2]], [{ _id: 'a1', name: 'Omar Rashid' }], [], 4); // 4 older agents with nothing yet
  res = await board(ME);
  assert.equal(res.body.me.rank, 6);
});

test('leaderboard: same closes -> more coins ranks first; coins alone rank the 0-close agents; full ties never share', async (t) => {
  const seen = stubBoard(
    t,
    [['a1', 1], ['a2', 1], ['a3', 1]],
    [
      { _id: 'a1', name: 'Hafiz Qasim' }, { _id: 'a2', name: 'Hani Mansour' }, { _id: 'a3', name: 'Mubashir Iqbal' },
      { _id: 'a4', name: 'Zara Noor' }, { _id: 'a5', name: 'Yusuf Ali' }, { _id: 'me', name: ME.name },
    ],
    [['a2', 300], ['a3', 100], ['a4', 80], ['a5', 80], ['me', 50], ['customer', 999]],
  );
  const res = await board(ME);
  assert.deepEqual(res.body.top.map((r) => [r.rank, r.name, r.closed, r.coins]), [
    // Other partners' coins are never sent; only the caller's.
    [1, 'Hani M.', 1, undefined],
    [2, 'Mubashir I.', 1, undefined],
    [3, 'Hafiz Q.', 1, undefined],
    [4, 'Zara N.', 0, undefined],
    [5, 'Yusuf A.', 0, undefined],
    [6, 'Sara Ali Hassan', 0, 50],
  ]);
  assert.ok(res.body.top.filter((r) => !r.isMe).every((r) => !('coins' in r)));
  assert.deepEqual(res.body.me, { rank: 6, closed: 0, coins: 50, name: 'Sara Ali Hassan' });
  // Earned coins only (no redeems, no uncredited awards); non-agents drop out through the User filter.
  assert.deepEqual(seen.coinPipeline[0].$match, { amount: { $gt: 0 }, $nor: [{ awardKey: { $type: 'string' }, balanceAfter: 0 }] });
  assert.ok(seen.userFilter._id.$in.includes('customer'));
  // An agent with no close and no coin is not listed and comes after everyone listed.
  const zero = await board({ _id: 'z', name: 'New Partner' });
  assert.deepEqual(zero.body.me, { rank: 7, closed: 0, coins: 0, name: 'New Partner' });
});

test('leaderboard: counts cached 60 s per month key; each caller still gets their own rank and name', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-23T10:00:00Z') });
  const seen = stubBoard(t, [['a1', 5], ['me', 3]], [{ _id: 'a1', name: 'Omar Rashid' }, { _id: 'me', name: 'Sara Ali Hassan' }]);
  let res = await board(ME);
  assert.deepEqual(res.body.me, { rank: 2, closed: 3, coins: 0, name: 'Sara Ali Hassan' });
  res = await board({ _id: 'a1', name: 'Omar Rashid' });
  assert.deepEqual(res.body.me, { rank: 1, closed: 5, coins: 0, name: 'Omar Rashid' });
  assert.deepEqual(res.body.top.map((r) => [r.name, r.isMe]), [['Omar Rashid', true], ['Sara H.', false]]);
  assert.equal(seen.aggregates, 1);
  t.mock.timers.tick(59 * 1000);
  await board(ME);
  assert.equal(seen.aggregates, 1);
  t.mock.timers.tick(2 * 1000); // 61 s
  await board(ME);
  assert.equal(seen.aggregates, 2);
  t.mock.timers.setTime(new Date('2026-10-31T20:00:10Z').getTime()); // new Dubai month: new key
  res = await board(ME);
  assert.equal(seen.aggregates, 3);
  assert.equal(res.body.month, '2026-11');
});

test('Lead has the month-count indexes', () => {
  const keys = Lead.schema.indexes().map(([k]) => JSON.stringify(k));
  assert.ok(keys.includes('{"agent":1,"createdAt":1}'));
  assert.ok(keys.includes('{"status":1,"createdAt":1}'));
});

/* ── /leads/stats additions ────────────────────────────────────────── */

test('stats: needConsent, approvalRate, lastMonth, trend; existing fields unchanged', async (t) => {
  const now = new Date();
  const at = (monthsBack, day) => new Date(now.getFullYear(), now.getMonth() - monthsBack, day, 12);
  const leads = [
    { status: 'draft', commissionStatus: 'none', createdAt: at(0, 1) },
    { status: 'submitted', commissionStatus: 'none', createdAt: at(0, 1) }, // unset consent (no consent flow) -> not counted
    { status: 'under_review', commissionStatus: 'none', createdAt: at(1, 3), consentStatus: 'sent1' }, // sent -> needs it
    { status: 'assigned', commissionStatus: 'none', createdAt: at(1, 3), consentStatus: 'conf1' },
    { status: 'approved', commissionStatus: 'pending', commission: 70, createdAt: at(0, 1) }, // unset -> not counted
    { status: 'rejected', commissionStatus: 'none', createdAt: at(2, 3) },
    { status: 'disbursed', commissionStatus: 'paid', commission: 900, createdAt: at(2, 3) },
  ];
  const paid = [
    { commission: 100, commissionPaidAt: at(0, 1) },
    { commission: 50, commissionPaidAt: at(0, 1) },
    { commission: 200, commissionPaidAt: at(1, 20) },
    { commission: 400, commissionPaidAt: at(3, 10) },
    { commission: 25, commissionPaidAt: at(5, 1) },
  ];
  const finds = [];
  t.mock.method(Lead, 'countDocuments', async (f) => (f.status === 'approved' ? 1 : f.status === 'disbursed' ? 1 : f.status === 'rejected' ? 1 : 7));
  t.mock.method(Lead, 'find', (f) => { finds.push(f); return { select: async () => (f.commissionStatus === 'paid' ? paid : leads) }; });
  let statusFilter;
  t.mock.method(EmployeeStatus, 'find', (f) => { statusFilter = f; return chain([{ _id: 'sent1' }]); });

  const res = fakeRes();
  await ctrl.stats({ user: { _id: 'u1' } }, res);
  assert.equal(res.statusCode, 200);
  const b = res.body;
  assert.equal(b.needConsent, 1);
  assert.equal(b.approvalRate, 33); // 2 of 6 non-draft
  assert.deepEqual(b.trend, [25, 0, 400, 0, 200, 150]);
  assert.deepEqual(b.lastMonth, { earned: 200 });
  assert.deepEqual(b.thisMonth, { submitted: 2, approved: 1, paid: 2, earned: 150 });
  assert.equal(b.total, 7);
  assert.equal(b.active, 4);
  assert.equal(b.paidEarnings, 900);
  assert.equal(b.pendingEarnings, 70);
  // Six month window starts at the first of the month five months back (server-local, like monthStart).
  assert.deepEqual(finds[1].commissionPaidAt, { $gte: new Date(now.getFullYear(), now.getMonth() - 5, 1) });
  assert.equal(statusFilter.statusType, 'whatsapp_consent');
  const rx = statusFilter.label.$regex;
  assert.ok(rx.test('Sent') && rx.test('SENT'));
  assert.ok(!rx.test('Consent Confirmed') && !rx.test('Consent Rejected'));
});

test('stats: a clawed-back lead is not approved / disbursed, still submitted', async (t) => {
  const now = new Date();
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1, 12);
  const leads = [
    { status: 'approved', commissionStatus: 'pending', createdAt: thisMonth },
    { status: 'approved', commissionStatus: 'clawed_back', createdAt: thisMonth, clawedBackAt: thisMonth },
    { status: 'disbursed', commissionStatus: 'clawed_back', createdAt: thisMonth, clawedBackAt: thisMonth },
    { status: 'rejected', commissionStatus: 'none', createdAt: thisMonth },
  ];
  const counts = [];
  t.mock.method(Lead, 'countDocuments', async (f) => { counts.push(f); return 0; });
  let selected;
  t.mock.method(Lead, 'find', (f) => ({ select: async (fields) => { if (!f.commissionStatus) selected = fields; return f.commissionStatus === 'paid' ? [] : leads; } }));
  t.mock.method(EmployeeStatus, 'find', () => chain([]));
  const res = fakeRes();
  await ctrl.stats({ user: { _id: 'u1' } }, res);
  assert.equal(res.statusCode, 200);
  const byStatus = (st) => counts.find((f) => f.status === st);
  assert.ok('clawedBackAt' in byStatus('approved') && byStatus('approved').clawedBackAt === null);
  assert.ok('clawedBackAt' in byStatus('disbursed') && byStatus('disbursed').clawedBackAt === null);
  assert.equal('clawedBackAt' in byStatus('rejected'), false);
  assert.equal('clawedBackAt' in counts.find((f) => !f.status && !f.cpvDone && !f.activateDone), false, 'total keeps them');
  assert.match(selected, /\bclawedBackAt\b/);
  assert.equal(res.body.thisMonth.submitted, 4);
  assert.equal(res.body.thisMonth.approved, 1);
  assert.equal(res.body.approvalRate, 25); // 1 of 4 submitted
});

test('stats: approvalRate 0 with no submitted leads', async (t) => {
  t.mock.method(Lead, 'countDocuments', async () => 0);
  t.mock.method(Lead, 'find', () => ({ select: async () => [] }));
  t.mock.method(EmployeeStatus, 'find', () => chain([]));
  const res = fakeRes();
  await ctrl.stats({ user: { _id: 'u1' } }, res);
  assert.equal(res.body.approvalRate, 0);
  assert.equal(res.body.needConsent, 0);
  assert.deepEqual(res.body.trend, [0, 0, 0, 0, 0, 0]);
});

test('routes: /leaderboard is registered before GET /:id', () => {
  const router = require('../routes/lead.routes');
  const gets = router.stack.filter((l) => l.route && l.route.methods.get).map((l) => l.route.path);
  assert.ok(gets.indexOf('/leaderboard') >= 0);
  assert.ok(gets.indexOf('/leaderboard') < gets.indexOf('/:id'));
});
