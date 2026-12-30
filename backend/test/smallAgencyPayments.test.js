const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const CardProduct = require('../models/CardProduct');
const AgencyPayout = require('../models/AgencyPayout');
const Notification = require('../models/Notification');
const SmallAgencyRate = require('../models/SmallAgencyRate');
const { PAID_PART_MESSAGE } = require('../services/leadMoney.service');
const ctrl = require('../controllers/lead.controller');

// Paying a small agency's leads: an agent amount of 0, an agency amount above the
// bank commission, and correcting a lead that got a wrong amount. No DB is touched.

const id = (c) => c.repeat(24);
const [SMALL, AGENT, CARD, PROC, ADMIN_ID] = ['1', 'a', 'c', '3', '9'].map(id);
const ADMIN = { _id: ADMIN_ID, role: 'admin', adminScope: null, name: 'Admin' };
const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'session', 'lean']) c[m] = () => c; return c; };
const matches = (doc, filter) => Object.entries(filter).every(([k, want]) => {
  if (k === '$or') return want.some((f) => matches(doc, f));
  const have = doc[k] ?? null;
  if (want && typeof want === 'object' && !(want instanceof mongoose.Types.ObjectId)) {
    if ('$in' in want) return want.$in.some((v) => String(v) === String(have));
    if ('$gt' in want) return have > want.$gt;
    if ('$ne' in want) return have !== want.$ne;
  }
  return want === null ? have === null : String(have) === String(want);
});

let n = 0;
const lead = (over = {}) => Lead.hydrate({
  _id: new mongoose.Types.ObjectId(), leadNumber: `LD-${++n}`, customerName: `Client ${n}`, productType: 'credit_card', cardProduct: CARD, customerSalary: 9000,
  agent: AGENT, superAgent: SMALL, smallAgency: SMALL, smallAgencyRate: { product: CARD, brackets: [{ minimumSalary: 5000, total: 100, agentAmount: 60 }] },
  agency: PROC, commissionRuleVersion: 2, status: 'disbursed', agencyPaymentStatus: 'pending',
  grossCommission: 850, commission: 60, commissionStatus: 'pending',
  agencyOverrideAmount: 40, agencyOverrideAgency: SMALL, agencyOverrideStatus: 'pending', ...over,
});

function world(t, leads, { before } = {}) {
  const w = { leads, notes: [], charged: [], payouts: [], wheres: [] };
  t.mock.method(Lead, 'find', (f) => chain(leads.filter((l) => matches(l, f))));
  t.mock.method(Lead, 'findById', (i) => chain(leads.find((l) => String(l._id) === String(i)) || null));
  t.mock.method(Lead, 'exists', async () => null);
  t.mock.method(Lead.prototype, 'save', async function save() {
    before?.(this);
    w.wheres.push(this.$where);
    return this;
  });
  t.mock.method(Lead.prototype, 'populate', async function populate() { return this; });
  t.mock.method(User, 'findById', () => chain({ _id: PROC, role: 'agency', clawbackDue: 0, bucketBalance: 10000 }));
  t.mock.method(User, 'findOne', () => chain(null));
  t.mock.method(User, 'find', () => chain([]));
  t.mock.method(User, 'findOneAndUpdate', (f, u) => {
    const text = JSON.stringify(u);
    w.charged.push(text);
    return chain({ bucketBalance: 0, clawbackDue: 0 });
  });
  t.mock.method(User, 'updateOne', async () => ({ matchedCount: 1 }));
  t.mock.method(AgencyPayout, 'create', async (d) => { w.payouts.push(d); return d; });
  t.mock.method(Notification, 'insertMany', async (docs) => { w.notes.push(...docs); return docs; });
  t.mock.method(CardProduct, 'findById', () => chain({ _id: CARD, commissionBrackets: [{ level: 'A', minimumSalary: 5000, receivable: 850, payable: 60, agencyOverride: 40 }] }));
  t.mock.method(SmallAgencyRate, 'findOne', () => chain({ brackets: [{ level: 'A', total: 600, agentAmount: 450 }] }));
  return w;
}
const run = async (name, body = {}, leadId) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await ctrl[name]({ params: { id: String(leadId) }, user: ADMIN, body }, res);
  return res;
};
const ids = (...leads) => ({ leadIds: leads.map((l) => String(l._id)) });
const toAgent = (w) => w.notes.filter((x) => String(x.recipient) === AGENT);

test('full settlement: a lead with agent amount 0 and a share is settled, without an "AED 0" message', async (t) => {
  const l = lead({ commission: 0, agencyOverrideAmount: 100 });
  const w = world(t, [l]);
  const r = await run('payFromBucketFull', ids(l));
  assert.equal(r.code, 200, r.body?.message);
  assert.equal(r.body.count, 1);
  assert.deepEqual([l.commissionStatus, l.agencyPaymentStatus, l.agencyOverrideStatus], ['paid', 'received', 'pending']);
  assert.equal(w.payouts[0].bucketUsed, 850);
  assert.deepEqual(toAgent(w), []);
});

test('full settlement: agent amount 0 and no share is still refused', async (t) => {
  const l = lead({ commission: 0, agencyOverrideAmount: 0 });
  world(t, [l]);
  assert.equal((await run('payFromBucketFull', ids(l))).code, 400);
});

test('full settlement: one message for the lead that pays the agent, none for the other', async (t) => {
  const [a, b] = [lead(), lead({ commission: 0, agencyOverrideAmount: 100 })];
  const w = world(t, [a, b]);
  await run('payFromBucketFull', ids(a, b));
  assert.equal(toAgent(w).length, 1);
  assert.match(toAgent(w)[0].body, /^1 commission\(s\) paid — AED 60 total/);
});

test('agent amount above the bank commission: the wallet pays the bank commission only', async (t) => {
  const l = lead({ grossCommission: 300, commission: 450, commissionStatus: 'payable' });
  const w = world(t, [l]);
  const r = await run('payFromBucketAgent', ids(l));
  assert.equal(r.code, 200, r.body?.message);
  assert.equal(w.payouts[0].bucketUsed, 300);
  assert.equal(l.payoutHistory[0].amount, 450);
});

test('the wallet cap counts per lead, after the hold, and only for small agencies', async (t) => {
  const small = lead({ grossCommission: 300, commission: 450, commissionStatus: 'payable' });
  const normal = lead({ grossCommission: 300, commission: 450, commissionStatus: 'payable', smallAgency: null, smallAgencyRate: undefined });
  const w = world(t, [small, normal]);
  t.mock.method(CardProduct, 'find', () => chain([{ _id: CARD, clawbackDays: 90 }]));
  await run('payFromBucketAgent', { ...ids(small, normal), holdPct: 10 });
  assert.equal(w.payouts[0].bucketUsed, 300 + 405);
});

test('commission by hand is refused on a small agency\'s lead', async (t) => {
  const l = lead({ status: 'approved' });
  world(t, [l]);
  const r = await run('setAgentCommission', { agentCommissionType: 'fixed', agentCommissionValue: 5 }, l._id);
  assert.equal(r.code, 400);
  assert.match(r.body.message, /small agency/i);
  assert.equal(l.commission, 60);
});

test('apply current amounts: the lead takes the rates of today, and the history says so without amounts', async (t) => {
  const l = lead({ status: 'approved' });
  world(t, [l]);
  const r = await run('applyAgencyRate', {}, l._id);
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual([l.commission, l.agencyOverrideAmount, l.agencyOverrideStatus], [450, 150, 'pending']);
  assert.equal(l.smallAgencyRate.brackets[0].total, 600);
  const last = l.statusHistory.at(-1);
  assert.equal(last.status, 'reward_updated');
  assert.equal(String(last.changedBy), ADMIN_ID);
  assert.doesNotMatch(last.note, /\d/);
});

for (const [why, over, message] of [
  ['the share was paid', { agencyOverrideStatus: 'paid' }, PAID_PART_MESSAGE],
  ['the agent was paid', { commissionStatus: 'paid' }, PAID_PART_MESSAGE],
  ['it is not a small agency\'s lead', { smallAgency: null }, /small agency/i],
  ['it is a draft', { status: 'draft' }, /sent/i],
  ['it was rejected', { status: 'rejected' }, /rejected/i],
]) {
  test(`apply current amounts is refused when ${why}`, async (t) => {
    const l = lead(over);
    world(t, [l]);
    const r = await run('applyAgencyRate', {}, l._id);
    assert.equal(r.code, 400);
    assert.match(r.body.message, message instanceof RegExp ? message : new RegExp(message));
    assert.equal(l.commission, 60);
  });
}

test('paying the agent only lands while the amount is still as it was read', async (t) => {
  const l = lead({ commissionStatus: 'payable' });
  const w = world(t, [l]);
  await run('markCommissionPaid', {}, l._id);
  assert.equal(w.wheres[0].commission, 60);
  assert.equal(w.wheres[0].commissionStatus, 'payable');
});

test('a hold is released only while it is the hold that was read: a rejection in between takes it away', async (t) => {
  const paid = () => lead({ commission: 60, commissionStatus: 'paid', holdAmount: 30 });
  const [one, two] = [paid(), paid()];
  const w = world(t, [one, two]);
  await run('releaseHold', {}, one._id);
  await run('bulkReleaseHolds', ids(two));
  assert.deepEqual(w.wheres.map((x) => [x.holdAmount, x.holdReleased, x.status]), [[30, { $ne: true }, { $ne: 'rejected' }], [30, { $ne: true }, { $ne: 'rejected' }]]);
});

test('volume bonuses are not for small agencies: they have their own monthly bonus', async (t) => {
  const VolumeBonus = require('../models/VolumeBonus');
  t.mock.method(VolumeBonus, 'find', () => ({ sort: async () => [{ threshold: 10, amount: 100 }] }));
  const { list } = require('../controllers/volumeBonus.controller');
  const get = async (user) => { let body; await list({ user }, { json: (b) => { body = b; }, status() { return this; } }); return body.length; };
  assert.equal(await get({ role: 'agent', isSmallAgency: true }), 0);
  assert.equal(await get({ role: 'agent' }), 1);
  assert.equal(await get(ADMIN), 1);
});
