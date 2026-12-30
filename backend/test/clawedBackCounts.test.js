const test = require('node:test');
const assert = require('node:assert/strict');
const Lead = require('../models/Lead');
const User = require('../models/User');
const Bank = require('../models/Bank');
const EmployeeStatus = require('../models/EmployeeStatus');
const VolumeBonus = require('../models/VolumeBonus');
const PromotionTier = require('../models/PromotionTier');
const PromotionAward = require('../models/PromotionAward');
const commissionService = require('../services/commission.service');
const promotionCtrl = require('../controllers/promotion.controller');
const adminCtrl = require('../controllers/admin.controller');
const leadCtrl = require('../controllers/lead.controller');
const superCtrl = require('../controllers/superAgent.controller');
const { makeCoinsService } = require('../services/coins.service');
const { DEFAULT_TIERS, defaultMissions } = require('../utils/coins');

// A clawed-back lead (clawedBackAt set) keeps status 'approved'/'disbursed' but must not count as an
// approval / disbursal in volume bonus, promotions, coin missions and dashboard counts.
// No DB is touched: model statics are stubbed per test. countDocuments / distinct run the real
// filter against in-memory leads with a small Mongo-style matcher, so a missing `clawedBackAt: null`
// shows up as a wrong count, not just a wrong filter shape.

const AGENT = 'dddddddddddddddddddddddd';
const SUPER = 'ffffffffffffffffffffffff';
const CLAWED = new Date('2026-12-04T09:00:00Z');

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

// Mongo semantics for the operators these counts use. `null` matches a missing or null field.
const isOps = (v) => v && typeof v === 'object' && !(v instanceof Date) && Object.keys(v).every((k) => k.startsWith('$'));
const cmp = (x) => (x instanceof Date ? x.getTime() : x);
const matchValue = (actual, cond) => {
  if (cond === null) return actual == null;
  if (!isOps(cond)) return String(actual) === String(cond);
  return Object.entries(cond).every(([op, v]) => {
    switch (op) {
      case '$in': return v.some((x) => (x === null ? actual == null : String(x) === String(actual)));
      case '$ne': return v === null ? actual != null : String(actual) !== String(v);
      case '$gte': return actual != null && cmp(actual) >= cmp(v);
      case '$gt': return actual != null && cmp(actual) > cmp(v);
      case '$lt': return actual != null && cmp(actual) < cmp(v);
      case '$lte': return actual != null && cmp(actual) <= cmp(v);
      default: throw new Error(`matcher: unsupported ${op}`);
    }
  });
};
const matches = (doc, filter = {}) => Object.entries(filter).every(([k, v]) => matchValue(doc[k], v));

// Aggregation expressions the dashboards group by: field paths, $cond, $ifNull, $not.
const evalExpr = (doc, e) => {
  if (typeof e === 'string' && e.startsWith('$')) return doc[e.slice(1)];
  if (!e || typeof e !== 'object' || e instanceof Date) return e;
  if ('$cond' in e) { const [c, a, b] = e.$cond; return evalExpr(doc, c) ? evalExpr(doc, a) : evalExpr(doc, b); }
  if ('$ifNull' in e) { const [x, d] = e.$ifNull; const v = evalExpr(doc, x); return v == null ? evalExpr(doc, d) : v; }
  if ('$not' in e) return !evalExpr(doc, e.$not[0]);
  throw new Error(`evalExpr: unsupported ${Object.keys(e)}`);
};

const stubLeadCounts = (t, leads) => {
  t.mock.method(Lead, 'countDocuments', (f) => Promise.resolve(leads.filter((l) => matches(l, f)).length));
  t.mock.method(Lead, 'distinct', (field, f) => Promise.resolve([...new Set(leads.filter((l) => matches(l, f)).map((l) => l[field]))]));
};

/* ── volume bonus ─────────────────────────────────────────────────── */

test('getMonthlyBonus: a clawed-back approved lead does not count toward the volume bonus', async (t) => {
  const inDec = new Date(2026, 11, 5);
  stubLeadCounts(t, [
    { agent: AGENT, status: 'approved', updatedAt: inDec },
    { agent: AGENT, status: 'disbursed', updatedAt: inDec },
    { agent: AGENT, status: 'approved', updatedAt: inDec, clawedBackAt: CLAWED },
  ]);
  const bonuses = [{ threshold: 2, amount: 100 }, { threshold: 3, amount: 300 }];
  t.mock.method(VolumeBonus, 'findOne', (f) =>
    chainOf(bonuses.filter((b) => b.threshold <= f.threshold.$lte).sort((a, b) => b.threshold - a.threshold)[0] || null));

  const r = await commissionService.getMonthlyBonus(AGENT, 2026, 11);
  assert.deepEqual(r, { approvedCount: 2, threshold: 2, amount: 100 });
});

test('getMonthlyBonus: only clawed-back approvals -> no bonus', async (t) => {
  stubLeadCounts(t, [{ agent: AGENT, status: 'disbursed', updatedAt: new Date(2026, 11, 5), clawedBackAt: CLAWED }]);
  t.mock.method(VolumeBonus, 'findOne', () => { throw new Error('should not look up a bonus'); });
  assert.deepEqual(await commissionService.getMonthlyBonus(AGENT, 2026, 11), { approvedCount: 0, threshold: 0, amount: 0 });
});

/* ── promotions ───────────────────────────────────────────────────── */

const TIER = { _id: 't1', name: 'Bronze', threshold: 1, productTypes: ['credit_card', 'loan', 'account'], windowType: 'lifetime', isActive: true };

const stubPromotion = (t, leads) => {
  stubLeadCounts(t, leads);
  t.mock.method(PromotionTier, 'find', () => chainOf([TIER]));
  t.mock.method(PromotionAward, 'find', () => chainOf([]));
  const upserts = [];
  t.mock.method(PromotionAward, 'updateOne', async (...a) => { upserts.push(a); return {}; });
  return upserts;
};

test('promotions myProgress: a clawed-back disbursed lead is not counted and earns no award', async (t) => {
  const upserts = stubPromotion(t, [
    { agent: AGENT, productType: 'credit_card', status: 'disbursed', createdAt: new Date(), clawedBackAt: CLAWED },
  ]);
  const res = fakeRes();
  await promotionCtrl.myProgress({ user: { _id: AGENT }, query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.lifetimeCount, 0);
  assert.equal(res.body.monthlyCount, 0);
  assert.equal(res.body.tiers[0].count, 0);
  assert.equal(res.body.tiers[0].achieved, false);
  assert.equal(upserts.length, 0);
});

test('promotions myProgress: a live disbursed lead still counts and earns the tier', async (t) => {
  const upserts = stubPromotion(t, [
    { agent: AGENT, productType: 'credit_card', status: 'disbursed', createdAt: new Date() },
    { agent: AGENT, productType: 'loan', status: 'disbursed', createdAt: new Date(), clawedBackAt: CLAWED },
  ]);
  const res = fakeRes();
  await promotionCtrl.myProgress({ user: { _id: AGENT }, query: {} }, res);
  assert.equal(res.body.lifetimeCount, 1);
  assert.equal(res.body.tiers[0].count, 1);
  assert.equal(upserts.length, 1);
  assert.equal(upserts[0][1].$setOnInsert.cardCount, 1);
});

test('promotions adminOverview skips agents whose only disbursed lead was clawed back', async (t) => {
  const upserts = stubPromotion(t, [
    { agent: AGENT, productType: 'credit_card', status: 'disbursed', createdAt: new Date(), clawedBackAt: CLAWED },
  ]);
  const res = fakeRes();
  await promotionCtrl.adminOverview({ user: { role: 'admin' }, query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(upserts.length, 0);
});

test('promotions monthlyCounts: the aggregation $match drops clawed-back leads', async (t) => {
  let pipeline;
  t.mock.method(Lead, 'aggregate', async (p) => { pipeline = p; return []; });
  t.mock.method(User, 'find', () => chainOf([]));
  const res = fakeRes();
  await promotionCtrl.monthlyCounts({ query: { month: '2026-12' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(pipeline[0].$match.status, 'disbursed');
  assert.ok('clawedBackAt' in pipeline[0].$match);
  assert.equal(pipeline[0].$match.clawedBackAt, null);
});

/* ── coin missions ────────────────────────────────────────────────── */

test('coins approvals mission: clawed-back approvals do not count, so the claim is refused', async () => {
  const NOW = new Date('2026-12-10T10:00:00Z');
  const inMonth = new Date('2026-12-05T10:00:00Z');
  const leads = [
    { agent: 'u1', status: 'approved', createdAt: inMonth },
    { agent: 'u1', status: 'disbursed', createdAt: inMonth },
    { agent: 'u1', status: 'disbursed', createdAt: inMonth, clawedBackAt: CLAWED },
  ];
  const chain = (docs) => { const c = { select: () => c, sort: () => c, limit: () => c, lean: async () => docs }; return c; };
  const svc = makeCoinsService({
    now: () => NOW,
    CoinSettings: { getSingleton: async () => ({ tiers: DEFAULT_TIERS, missions: defaultMissions() }) },
    CoinTransaction: {
      find: () => chain([]),
      exists: async () => null,
      create: async () => { throw new Error('must not pay'); },
    },
    Lead: { countDocuments: async (f) => leads.filter((l) => matches(l, f)).length },
    CoinActivity: { countDocuments: async () => 0 },
    EmployeeStatus: { find: () => chain([]) },
  });
  const { items } = await svc.missions('u1');
  const approvals = items.find((m) => m.key === 'approvals');
  assert.equal(approvals.target, 3);
  assert.equal(approvals.progress, 2);
  await assert.rejects(svc.claimMission('u1', 'approvals'), { status: 400 });
});

/* ── admin dashboards ─────────────────────────────────────────────── */

// The overview's group-by-status pipeline, run against in-memory leads the way Mongo
// would (honours a leading $match, evaluates the group key); money aggregates return nothing.
const stubOverview = (t, leads) => {
  stubLeadCounts(t, leads);
  t.mock.method(User, 'countDocuments', async () => 0);
  t.mock.method(Bank, 'countDocuments', async () => 0);
  const pipelines = [];
  t.mock.method(Lead, 'aggregate', async (p) => {
    const group = p.find((s) => s.$group)?.$group;
    const key = group?._id;
    if (!(key === '$status' || key?.$cond)) return [];
    pipelines.push(p);
    const match = p.find((s) => s.$match);
    const by = {};
    leads.filter((l) => !match || matches(l, match.$match)).forEach((l) => {
      const k = evalExpr(l, key);
      by[k] = (by[k] || 0) + 1;
    });
    return Object.entries(by).map(([_id, count]) => ({ _id, count }));
  });
  return pipelines;
};

test('admin overview: approved / active / pipeline / CPV / activated counts skip clawed-back leads', async (t) => {
  const now = new Date();
  const leads = [
    { status: 'submitted', createdAt: now },
    { status: 'approved', createdAt: now, cpvDone: true, activateDone: true },
    { status: 'approved', createdAt: now, cpvDone: true, activateDone: true, clawedBackAt: CLAWED },
    { status: 'disbursed', createdAt: now, clawedBackAt: CLAWED },
  ];
  const pipelines = stubOverview(t, leads);

  const res = fakeRes();
  await adminCtrl.overview({ user: { role: 'admin' } }, res);
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.equal(res.body.totalLeads, 4); // still counted as submitted leads
  assert.equal(res.body.approvedLeads, 1);
  assert.equal(res.body.activeLeads, 2); // submitted + the live approved
  assert.equal(res.body.cpvDoneLeads, 1);
  assert.equal(res.body.activateDoneLeads, 1);
  const stage = (s) => res.body.pipeline.find((p) => p.status === s)?.count;
  assert.equal(stage('approved'), 1);
  assert.equal(stage('disbursed'), 0);
  assert.equal(stage('submitted'), 1);
  // Clawed-back leads are their own stage, so the chart adds up to totalLeads.
  assert.equal(pipelines.length, 1);
  assert.equal(pipelines[0].some((s) => s.$match), false, 'no lead dropped from the chart');
  const clawed = res.body.pipeline.find((p) => p._id === 'clawed_back');
  assert.deepEqual(clawed, { _id: 'clawed_back', status: 'clawed_back', label: 'Clawed Back', count: 2 });
  assert.equal(res.body.pipeline.reduce((sum, p) => sum + p.count, 0), res.body.totalLeads);
});

test('admin overview: no clawed-back lead → no clawed_back stage', async (t) => {
  stubOverview(t, [{ status: 'submitted', createdAt: new Date() }, { status: 'approved', createdAt: new Date() }]);
  const res = fakeRes();
  await adminCtrl.overview({ user: { role: 'admin' } }, res);
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.equal(res.body.pipeline.some((p) => p.status === 'clawed_back' || p._id === 'clawed_back'), false);
  assert.equal(res.body.pipeline.reduce((sum, p) => sum + p.count, 0), 2);
});

test('admin getAgent: approved count skips a clawed-back lead but total keeps it', async (t) => {
  t.mock.method(User, 'findOne', () => chainOf({ _id: AGENT, isSuperAgent: false }));
  const calls = [];
  t.mock.method(Lead, 'find', () => chainOf([
    { status: 'approved' },
    { status: 'disbursed' },
    { status: 'disbursed', clawedBackAt: CLAWED },
    { status: 'submitted' },
  ], calls));
  const res = fakeRes();
  await adminCtrl.getAgent({ params: { id: AGENT } }, res);
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.equal(res.body.stats.total, 4);
  assert.equal(res.body.stats.approved, 2);
  assert.match(calls.find((c) => c[0] === 'select')[1], /\bclawedBackAt\b/);
});

test('admin agent list: approved counts disbursed leads too, without clawed-back ones', async (t) => {
  t.mock.method(User, 'find', () => chainOf([]));
  t.mock.method(User, 'aggregate', async () => []);
  let pipeline;
  t.mock.method(Lead, 'aggregate', async (p) => { pipeline = p; return []; });
  const res = fakeRes();
  await adminCtrl.listAgents({ user: { role: 'admin' } }, res);
  assert.equal(res.statusCode, 200, res.body?.message);
  const cond = pipeline.find((s) => s.$group).$group.approved.$sum.$cond[0];
  assert.deepEqual(cond, { $and: [{ $in: ['$status', ['approved', 'disbursed']] }, { $not: ['$clawedBackAt'] }] });
});

/* ── super agent ──────────────────────────────────────────────────── */

test('super agent sub-agents: approvedLeads excludes clawed-back leads, total keeps them', async (t) => {
  t.mock.method(User, 'find', () => chainOf([]));
  let pipeline;
  t.mock.method(Lead, 'aggregate', async (p) => { pipeline = p; return []; });
  const res = fakeRes();
  await superCtrl.subAgents({ user: { _id: SUPER, isSuperAgent: true, superAgentCode: 'SA1' } }, res);
  assert.equal(res.statusCode, 200, res.body?.message);
  const group = pipeline.find((s) => s.$group).$group;
  assert.deepEqual(group.total, { $sum: 1 });
  assert.deepEqual(group.approved.$sum.$cond[0], {
    $and: [{ $in: ['$status', ['approved', 'disbursed']] }, { $not: ['$clawedBackAt'] }],
  });
});

/* ── agent dashboard (/leads/stats) ───────────────────────────────── */

test('agent stats: CPV done / activated skip clawed-back leads (like the cpv_done / activated views)', async (t) => {
  const now = new Date();
  const leads = [
    { agent: AGENT, status: 'approved', cpvDone: true, activateDone: true, createdAt: now },
    { agent: AGENT, status: 'approved', cpvDone: true, activateDone: true, createdAt: now, clawedBackAt: CLAWED },
    { agent: AGENT, status: 'disbursed', cpvDone: true, activateDone: false, createdAt: now, clawedBackAt: CLAWED },
    { agent: 'someone else', status: 'approved', cpvDone: true, activateDone: true, createdAt: now },
  ];
  stubLeadCounts(t, leads);
  t.mock.method(Lead, 'find', (f) => ({ select: async () => leads.filter((l) => matches(l, f)) }));
  t.mock.method(EmployeeStatus, 'find', () => chainOf([]));
  const res = fakeRes();
  await leadCtrl.stats({ user: { _id: AGENT } }, res);
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.equal(res.body.total, 3); // still submitted
  assert.equal(res.body.cpvDone, 1);
  assert.equal(res.body.activateDone, 1);
  assert.equal(res.body.approved, 1);
  assert.equal(res.body.disbursed, 0);
});
