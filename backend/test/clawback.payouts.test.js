const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const User = require('../models/User');
const AgencyPayout = require('../models/AgencyPayout');
const CardProduct = require('../models/CardProduct');
const Notification = require('../models/Notification');
const ctrl = require('../controllers/lead.controller');
const { takeFromDue, payOnLead, CLAWED_BACK_MESSAGE } = require('../services/clawback.service');

// Every payout repays the person's clawback debt (User.clawbackDue) first, and
// no payout lands on a clawed-back lead. No DB is touched: model statics are
// stubbed per test (t.mock.method restores them).

const AGENT = 'dddddddddddddddddddddddd';
const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ADMIN = 'eeeeeeeeeeeeeeeeeeeeeeee';
const CARD = 'cccccccccccccccccccccccc';
const LEAD_1 = '5aaaaaaaaaaaaaaaaaaaaaa1';
const LEAD_2 = '5aaaaaaaaaaaaaaaaaaaaaa2';
const ADMIN_USER = { _id: ADMIN, role: 'admin', adminScope: null, name: 'Admin' };

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

const leadDoc = (extra = {}) => Lead.hydrate({
  _id: LEAD_1,
  leadNumber: 'LD-1',
  customerName: 'Claire',
  phone: '971500000000',
  productType: 'credit_card',
  status: 'approved',
  agency: AGENCY,
  agent: AGENT,
  cardProduct: CARD,
  commission: 500,
  grossCommission: 800,
  commissionStatus: 'payable',
  holdAmount: 0,
  agencyOverrideStatus: 'none',
  agencyOverrideAmount: 0,
  agencyPaymentStatus: 'received',
  payoutHistory: [],
  ...extra,
});

const query = (value) => {
  const q = { select: () => q, lean: () => q, then: (ok, ko) => Promise.resolve(value).then(ok, ko) };
  return q;
};

// People's clawbackDue live in `dues`; User.updateOne applies the conditional
// $inc the way MongoDB would. `log` keeps the order of reads, debt changes and saves.
function stubWorld(t, dues, { agency = null } = {}) {
  const seen = { log: [], reads: [], dueUpdates: [], saves: [], notifications: [], agencyPayouts: [], bucketWrites: [] };
  t.mock.method(User, 'findById', (id) => {
    const key = String(id);
    if (agency && key === String(agency._id)) return query(agency);
    seen.reads.push(dues[key]);
    seen.log.push(`read ${key} ${dues[key]}`);
    return query(key in dues ? { _id: key, clawbackDue: dues[key] } : null);
  });
  t.mock.method(User, 'updateOne', async (filter, update) => {
    const key = String(filter._id);
    seen.dueUpdates.push([filter, update]);
    const min = filter.clawbackDue?.$gte;
    if (!(key in dues) || (min !== undefined && dues[key] < min)) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    dues[key] += update.$inc.clawbackDue;
    seen.log.push(`inc ${key} ${update.$inc.clawbackDue}`);
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  });
  seen.agencySave = t.mock.method(User.prototype, 'save', async function save() { seen.log.push('save agency'); return this; });
  // The bucket in the DB: an $inc here lands on top of whatever else changed it.
  seen.bucketInDb = agency ? agency.bucketBalance : 0;
  t.mock.method(User, 'findByIdAndUpdate', async (id, update, opts) => {
    seen.bucketWrites.push([String(id), update, opts]);
    seen.bucketInDb += update.$inc.bucketBalance;
    return { _id: id, bucketBalance: seen.bucketInDb };
  });
  // creditWallet's one conditional write: `bucketBalance: { $gte }` is applied
  // to the bucket in the DB (a miss writes nothing). Filters kept in bucketFilters.
  seen.bucketFilters = [];
  t.mock.method(User, 'findOneAndUpdate', async (filter, update, opts) => {
    const min = filter.bucketBalance?.$gte;
    if (!agency || String(filter._id) !== String(agency._id) || (min !== undefined && seen.bucketInDb < min)) return null;
    seen.bucketFilters.push(filter);
    seen.bucketWrites.push([String(filter._id), update, opts]);
    seen.bucketInDb += update.$inc.bucketBalance;
    return { _id: filter._id, bucketBalance: seen.bucketInDb };
  });
  t.mock.method(User, 'find', () => query([]));
  t.mock.method(Lead.prototype, 'save', async function save() {
    seen.saves.push({ id: String(this._id), where: this.$where, payout: this.payoutHistory.map((p) => ({ amount: p.amount, clawbackDeducted: p.clawbackDeducted })) });
    seen.log.push(`save ${this._id}`);
    return this;
  });
  t.mock.method(Lead.prototype, 'populate', async function populate() { return this; });
  t.mock.method(Notification, 'insertMany', async (docs) => { seen.notifications.push(...docs); return docs; });
  t.mock.method(AgencyPayout, 'create', async (doc) => { seen.agencyPayouts.push(doc); return doc; });
  t.mock.method(CardProduct, 'findById', () => query({ clawbackDays: 30 }));
  t.mock.method(CardProduct, 'find', () => query([{ _id: CARD, clawbackDays: 30 }]));
  return seen;
}

const run = async (handler, req) => {
  const res = fakeRes();
  await handler({ user: ADMIN_USER, params: {}, body: {}, ...req }, res);
  return res;
};

const entries = (lead) => lead.payoutHistory.map((p) => ({ amount: p.amount, clawbackDeducted: p.clawbackDeducted }));

// ── takeFromDue ──────────────────────────────────────────────────────

test('takeFromDue: the payout first covers the debt; $inc only what was taken', async (t) => {
  const dues = { [AGENT]: 400 };
  const seen = stubWorld(t, dues);
  assert.deepEqual(await takeFromDue(AGENT, 500), { deducted: 400, sent: 100 });
  assert.deepEqual(seen.dueUpdates, [[{ _id: AGENT, clawbackDue: { $gte: 400 } }, { $inc: { clawbackDue: -400 } }]]);
  assert.equal(dues[AGENT], 0);
});

test('takeFromDue: no debt → no write; no person → nothing read', async (t) => {
  const seen = stubWorld(t, { [AGENT]: 0 });
  assert.deepEqual(await takeFromDue(AGENT, 500), { deducted: 0, sent: 500 });
  assert.equal(seen.dueUpdates.length, 0);
  assert.deepEqual(await takeFromDue(null, 500), { deducted: 0, sent: 500 });
  assert.equal(seen.reads.length, 1);
});

test('takeFromDue: another payout took part of the debt first → re-reads once and takes what is left', async (t) => {
  const dues = { [AGENT]: 400 };
  const seen = stubWorld(t, dues);
  const real = User.updateOne;
  let first = true;
  t.mock.method(User, 'updateOne', async (...args) => {
    if (first) { first = false; dues[AGENT] = 100; } // the other payout lands between our read and write
    return real(...args);
  });
  assert.deepEqual(await takeFromDue(AGENT, 500), { deducted: 100, sent: 400 });
  assert.deepEqual(seen.reads, [400, 100]);
  assert.equal(dues[AGENT], 0);
});

test('takeFromDue: still racing after the retry → takes nothing (the debt waits for the next payout)', async (t) => {
  const dues = { [AGENT]: 400 };
  stubWorld(t, dues);
  t.mock.method(User, 'updateOne', async () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }));
  assert.deepEqual(await takeFromDue(AGENT, 500), { deducted: 0, sent: 500 });
  assert.equal(dues[AGENT], 400);
});

// ── payOnLead: the guarded write, through real Mongoose save() ──────

test('payOnLead: the save is filtered on not clawed back + expected state; a miss puts the debt back', async (t) => {
  const dues = { [AGENT]: 400 };
  stubWorld(t, dues);
  t.mock.method(Lead.prototype, 'save', Object.getPrototypeOf(Lead.prototype).save); // the real save
  const wheres = [];
  let matched = 1;
  t.mock.method(Lead.collection, 'updateOne', async (where) => {
    wheres.push(where);
    return { acknowledged: true, matchedCount: matched, modifiedCount: matched };
  });
  const write = (lead) => ({ deducted, sent }) => {
    lead.payoutHistory.push({ amount: sent, clawbackDeducted: deducted });
    lead.commissionStatus = 'paid';
  };

  const ok = leadDoc();
  assert.deepEqual(await payOnLead(ok, { to: AGENT, net: 500, expect: { commissionStatus: 'payable' }, write: write(ok) }), { deducted: 400, sent: 100 });
  assert.equal(wheres[0].clawedBackAt, null);
  assert.equal(wheres[0].commissionStatus, 'payable');
  assert.equal(dues[AGENT], 0);

  dues[AGENT] = 300;
  matched = 0; // a clawback claimed the lead between our read and this write
  const raced = leadDoc({ _id: LEAD_2 });
  assert.equal(await payOnLead(raced, { to: AGENT, net: 500, expect: { commissionStatus: 'payable' }, write: write(raced) }), null);
  assert.equal(dues[AGENT], 300, 'debt taken for the failed payout is put back');
});

// ── markCommissionPaid ───────────────────────────────────────────────

test('markCommissionPaid: commission 500, due 400 → agent gets 100, 400 repays the debt', async (t) => {
  const dues = { [AGENT]: 400 };
  const seen = stubWorld(t, dues);
  const lead = leadDoc();
  t.mock.method(Lead, 'findById', async () => lead);
  const res = await run(ctrl.markCommissionPaid, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(entries(lead), [{ amount: 100, clawbackDeducted: 400 }]);
  assert.equal(lead.commissionStatus, 'paid');
  assert.equal(dues[AGENT], 0);
  assert.deepEqual(seen.saves[0].where, { clawedBackAt: null, commissionStatus: 'payable', commission: 500 });
  assert.equal(seen.notifications.length, 1);
  assert.equal(seen.notifications[0].body, 'Claire — AED 100 commission paid · AED 400 clawback recovered');
  assert.ok(seen.notifications[0].body.endsWith(' · AED 400 clawback recovered'));
});

test('markCommissionPaid: no debt → payout and notification exactly as before', async (t) => {
  const seen = stubWorld(t, { [AGENT]: 0 });
  const lead = leadDoc();
  t.mock.method(Lead, 'findById', async () => lead);
  await run(ctrl.markCommissionPaid, { params: { id: LEAD_1 } });
  assert.deepEqual(entries(lead), [{ amount: 500, clawbackDeducted: 0 }]);
  assert.equal(seen.dueUpdates.length, 0);
  assert.equal(seen.notifications[0].body, 'Claire — AED 500 commission paid');
});

test('markCommissionPaid with a hold: the debt comes out of the part sent now', async (t) => {
  const dues = { [AGENT]: 150 };
  const seen = stubWorld(t, dues);
  const lead = leadDoc();
  t.mock.method(Lead, 'findById', async () => lead);
  await run(ctrl.markCommissionPaid, { params: { id: LEAD_1 }, body: { holdPct: 20 } });
  assert.equal(lead.holdAmount, 100);
  assert.deepEqual(entries(lead), [{ amount: 250, clawbackDeducted: 150 }]);
  assert.equal(seen.notifications[0].body, 'Claire — AED 250 paid · AED 100 on hold · AED 150 clawback recovered');
});

test('markCommissionPaid: a clawed-back lead is refused (nothing paid, debt untouched)', async (t) => {
  const dues = { [AGENT]: 400 };
  const seen = stubWorld(t, dues);
  t.mock.method(Lead, 'findById', async () => leadDoc({ clawedBackAt: new Date('2026-11-01T00:00:00Z') }));
  const res = await run(ctrl.markCommissionPaid, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: CLAWED_BACK_MESSAGE });
  assert.equal(seen.saves.length, 0);
  assert.equal(seen.reads.length, 0);
  assert.equal(dues[AGENT], 400);
});

test('markCommissionPaid: clawed back between the read and the write → 400, debt put back', async (t) => {
  const dues = { [AGENT]: 400 };
  stubWorld(t, dues);
  const lead = leadDoc();
  t.mock.method(Lead, 'findById', async () => lead);
  t.mock.method(Lead.prototype, 'save', async function save() { throw new mongoose.Error.VersionError(this, 0, ['payoutHistory']); });
  t.mock.method(Lead, 'exists', async () => ({ _id: LEAD_1 }));
  const res = await run(ctrl.markCommissionPaid, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: CLAWED_BACK_MESSAGE });
  assert.equal(dues[AGENT], 400);
});

test('markCommissionPaid: paid by someone else between the read and the write → not payable, debt put back', async (t) => {
  const dues = { [AGENT]: 400 };
  stubWorld(t, dues);
  t.mock.method(Lead, 'findById', async () => leadDoc());
  t.mock.method(Lead.prototype, 'save', async function save() { throw new mongoose.Error.VersionError(this, 0, ['payoutHistory']); });
  t.mock.method(Lead, 'exists', async () => null);
  const res = await run(ctrl.markCommissionPaid, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: 'Commission is not payable' });
  assert.equal(dues[AGENT], 400);
});

// ── bulkMarkPaid ─────────────────────────────────────────────────────

test('bulkMarkPaid: one agent, 500 + 500, due 600 → lead by lead, the debt is taken once', async (t) => {
  const dues = { [AGENT]: 600 };
  const seen = stubWorld(t, dues);
  const leads = [leadDoc(), leadDoc({ _id: LEAD_2 })];
  let filter;
  t.mock.method(Lead, 'find', async (f) => { filter = f; return leads; });
  const res = await run(ctrl.bulkMarkPaid, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { count: 2 });
  assert.equal(filter.clawedBackAt, null);
  assert.deepEqual(entries(leads[0]), [{ amount: 0, clawbackDeducted: 500 }]);
  assert.deepEqual(entries(leads[1]), [{ amount: 400, clawbackDeducted: 100 }]);
  const total = seen.dueUpdates.reduce((s, [, u]) => s + u.$inc.clawbackDue, 0);
  assert.equal(total, -600);
  assert.ok(seen.reads.every((d) => d >= 0), `due read as ${seen.reads}`);
  assert.deepEqual(seen.reads, [600, 100]);
  // Lead 2's debt is read only after lead 1 is paid
  assert.deepEqual(seen.log, [`read ${AGENT} 600`, `inc ${AGENT} -500`, `save ${LEAD_1}`, `read ${AGENT} 100`, `inc ${AGENT} -100`, `save ${LEAD_2}`]);
  assert.equal(dues[AGENT], 0);
  assert.equal(seen.notifications[0].body, '2 commission(s) paid — AED 400 total · AED 600 clawback recovered');
});

test('bulkMarkPaid: a lead clawed back mid-run is skipped and its debt put back', async (t) => {
  const dues = { [AGENT]: 100 };
  const seen = stubWorld(t, dues);
  const leads = [leadDoc(), leadDoc({ _id: LEAD_2 })];
  t.mock.method(Lead, 'find', async () => leads);
  t.mock.method(Lead.prototype, 'save', async function save() {
    if (String(this._id) === LEAD_1) throw new mongoose.Error.VersionError(this, 0, ['payoutHistory']);
    return this;
  });
  const res = await run(ctrl.bulkMarkPaid, { body: {} });
  assert.deepEqual(res.body, { count: 1 });
  assert.deepEqual(entries(leads[1]), [{ amount: 400, clawbackDeducted: 100 }]);
  assert.equal(dues[AGENT], 0);
  assert.equal(seen.notifications[0].body, '1 commission(s) paid — AED 400 total · AED 100 clawback recovered');
});

test('bulkMarkPaid with a hold: the total is what was sent (net of the hold and the debt), like the single payout', async (t) => {
  const dues = { [AGENT]: 150 };
  const seen = stubWorld(t, dues);
  const leads = [leadDoc(), leadDoc({ _id: LEAD_2 })];
  t.mock.method(Lead, 'find', async () => leads);
  const res = await run(ctrl.bulkMarkPaid, { body: { leadIds: [LEAD_1, LEAD_2], holdPct: 20 } });
  assert.deepEqual(res.body, { count: 2 });
  // 500 each, 100 held each → 400 + 400 net; 150 repays the debt → 650 sent
  assert.deepEqual(entries(leads[0]), [{ amount: 250, clawbackDeducted: 150 }]);
  assert.deepEqual(entries(leads[1]), [{ amount: 400, clawbackDeducted: 0 }]);
  assert.equal(seen.notifications.length, 1);
  assert.equal(seen.notifications[0].body, '2 commission(s) paid — AED 650 total · AED 200 on hold · AED 150 clawback recovered');
});

test('bulkMarkPaid with a hold, no debt: total net of the hold only', async (t) => {
  const seen = stubWorld(t, { [AGENT]: 0 });
  t.mock.method(Lead, 'find', async () => [leadDoc()]);
  await run(ctrl.bulkMarkPaid, { body: { leadIds: [LEAD_1], holdPct: 20 } });
  assert.equal(seen.notifications[0].body, '1 commission(s) paid — AED 400 total · AED 100 on hold');
});

test('payFromBucketFull with a hold: the agent is told what was sent, not the commission', async (t) => {
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
  const seen = stubWorld(t, { [AGENT]: 0 }, { agency });
  t.mock.method(Lead, 'find', async () => [leadDoc({ status: 'disbursed', commissionStatus: 'pending', agencyPaymentStatus: 'pending' })]);
  const res = await run(ctrl.payFromBucketFull, { body: { leadIds: [LEAD_1], holdPct: 50 } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(seen.notifications[0].body, '1 commission(s) paid — AED 250 total · AED 250 on hold');
});

// ── bulkMarkReceived ────────────────────────────────────────────────

test('bulkMarkReceived: "Commission Ready" and payable only for the leads this call moved to received', async (t) => {
  const seen = stubWorld(t, {});
  const updates = [];
  t.mock.method(Lead, 'updateMany', async (f, u) => { updates.push([f, u]); return { matchedCount: 1, modifiedCount: 1 }; });
  let reread;
  t.mock.method(Lead, 'find', (f) => {
    reread = f;
    return query([{ _id: LEAD_1, customerName: 'Claire', agency: AGENCY, agent: AGENT, commission: 500 }]);
  });
  // LEAD_2 was selected too but was not awaiting confirmation (still pending).
  const res = await run(ctrl.bulkMarkReceived, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { count: 1 });
  const [[f1, u1], [f2, u2]] = updates;
  assert.deepEqual(f1, { _id: { $in: [LEAD_1, LEAD_2] }, agencyPaymentStatus: 'agency_paid' });
  assert.equal(u1.agencyPaymentStatus, 'received');
  // The re-read picks the leads stamped by this call
  assert.equal(reread.agencyPaymentStatus, 'received');
  assert.equal(reread.agencyPaymentReceivedAt, u1.agencyPaymentReceivedAt);
  // Payable flip only on those
  assert.deepEqual(f2._id, { $in: [LEAD_1] });
  assert.deepEqual(u2, { commissionStatus: 'payable' });
  assert.deepEqual(seen.notifications.map((n) => [String(n.recipient), n.title, String(n.lead)]).sort(), [
    [AGENCY, 'Commission Ready', LEAD_1],
    [AGENT, 'Commission Ready', LEAD_1],
  ].sort());
});

test('bulkMarkReceived: a lead without an agent amount sends no "Commission Ready"', async (t) => {
  const seen = stubWorld(t, {});
  t.mock.method(Lead, 'updateMany', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  t.mock.method(Lead, 'find', () => query([{ _id: LEAD_1, customerName: 'Claire', agency: AGENCY, agent: AGENT, commission: 0 }]));
  const res = await run(ctrl.bulkMarkReceived, { body: { leadIds: [LEAD_1] } });
  assert.deepEqual(res.body, { count: 1 });
  assert.deepEqual(seen.notifications, []);
});

test('bulkMarkReceived: nothing was awaiting confirmation → nothing flipped, nobody notified', async (t) => {
  const seen = stubWorld(t, {});
  const updates = [];
  t.mock.method(Lead, 'updateMany', async (f, u) => { updates.push([f, u]); return { matchedCount: 0, modifiedCount: 0 }; });
  const find = t.mock.method(Lead, 'find', () => query([]));
  const res = await run(ctrl.bulkMarkReceived, { body: { leadIds: [LEAD_1] } });
  assert.deepEqual(res.body, { count: 0 });
  assert.equal(updates.length, 1);
  assert.equal(find.mock.callCount(), 0);
  assert.equal(seen.notifications.length, 0);
});

// ── holds ────────────────────────────────────────────────────────────

test('releaseHold: hold 200, due 150 → 150 recorded as holdClawbackDeducted', async (t) => {
  const dues = { [AGENT]: 150 };
  const seen = stubWorld(t, dues);
  const lead = leadDoc({ commissionStatus: 'paid', holdAmount: 200, holdReleased: false });
  t.mock.method(Lead, 'findById', async () => lead);
  const res = await run(ctrl.releaseHold, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 200);
  assert.equal(lead.holdReleased, true);
  assert.equal(lead.holdClawbackDeducted, 150);
  assert.equal(dues[AGENT], 0);
  assert.deepEqual(seen.saves[0].where, { clawedBackAt: null, holdReleased: { $ne: true }, holdAmount: 200, status: { $ne: 'rejected' } });
  assert.equal(seen.notifications[0].body, 'Claire — AED 50 hold released · AED 150 clawback recovered');
});

test('releaseHold: a clawed-back lead is refused', async (t) => {
  const seen = stubWorld(t, { [AGENT]: 150 });
  t.mock.method(Lead, 'findById', async () => leadDoc({ holdAmount: 200, clawedBackAt: new Date() }));
  const res = await run(ctrl.releaseHold, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: CLAWED_BACK_MESSAGE });
  assert.equal(seen.saves.length, 0);
});

test('bulkReleaseHolds: lead by lead, unclawed and unreleased only, records holdClawbackDeducted', async (t) => {
  const dues = { [AGENT]: 250 };
  const seen = stubWorld(t, dues);
  const leads = [leadDoc({ holdAmount: 200 }), leadDoc({ _id: LEAD_2, holdAmount: 200 })];
  let filter;
  t.mock.method(Lead, 'find', async (f) => { filter = f; return leads; });
  const res = await run(ctrl.bulkReleaseHolds, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.deepEqual(res.body, { count: 2 });
  assert.equal(filter.clawedBackAt, null);
  assert.deepEqual(seen.saves.map((s) => [s.id, s.where]), [
    [LEAD_1, { clawedBackAt: null, holdReleased: { $ne: true }, holdAmount: 200, status: { $ne: 'rejected' } }],
    [LEAD_2, { clawedBackAt: null, holdReleased: { $ne: true }, holdAmount: 200, status: { $ne: 'rejected' } }],
  ]);
  assert.deepEqual(leads.map((l) => [l.holdReleased, l.holdClawbackDeducted]), [[true, 200], [true, 50]]);
  assert.deepEqual(seen.reads, [250, 50]);
  assert.equal(dues[AGENT], 0);
  assert.deepEqual(seen.notifications.map((n) => n.body), [
    'Claire — AED 0 hold released · AED 200 clawback recovered',
    'Claire — AED 150 hold released · AED 50 clawback recovered',
  ]);
});

// ── agency override ─────────────────────────────────────────────────

test('markAgencyOverridePaid: override 50, due 80 → all 50 repays the debt', async (t) => {
  const SUPER = 'ffffffffffffffffffffffff';
  const dues = { [SUPER]: 80 };
  const seen = stubWorld(t, dues);
  const lead = leadDoc({ agencyOverrideAgency: SUPER, agencyOverrideAmount: 50, agencyOverrideStatus: 'pending' });
  t.mock.method(Lead, 'findById', async () => lead);
  const res = await run(ctrl.markAgencyOverridePaid, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 200);
  assert.equal(lead.agencyOverrideStatus, 'paid');
  assert.equal(lead.agencyOverrideClawbackDeducted, 50);
  assert.equal(dues[SUPER], 30);
  assert.deepEqual(seen.saves[0].where, { clawedBackAt: null, agencyOverrideStatus: 'pending', agencyOverrideAmount: 50 });
  assert.equal(seen.notifications[0].body, 'Claire — AED 0 referral bonus paid · AED 50 clawback recovered');
});

test('markAgencyOverridePaid: a referral agency that is not the lead\'s agency gets no lead link (it would 404)', async (t) => {
  const REFERRAL = '9aaaaaaaaaaaaaaaaaaaaaa9';
  const seen = stubWorld(t, { [REFERRAL]: 0 });
  const lead = leadDoc({ agencyOverrideAgency: REFERRAL, agencyOverrideAmount: 50, agencyOverrideStatus: 'pending' });
  t.mock.method(Lead, 'findById', async () => lead);
  const res = await run(ctrl.markAgencyOverridePaid, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 200);
  assert.equal(seen.notifications.length, 1);
  assert.equal(String(seen.notifications[0].recipient), REFERRAL);
  assert.equal(seen.notifications[0].title, 'Referral Bonus Paid');
  assert.equal(seen.notifications[0].lead, undefined);
});

test('markAgencyOverridePaid: the lead\'s super agent keeps the lead link', async (t) => {
  const SUPER = 'ffffffffffffffffffffffff';
  const seen = stubWorld(t, { [SUPER]: 0 });
  const lead = leadDoc({ superAgent: SUPER, agencyOverrideAgency: SUPER, agencyOverrideAmount: 50, agencyOverrideStatus: 'pending' });
  t.mock.method(Lead, 'findById', async () => lead);
  await run(ctrl.markAgencyOverridePaid, { params: { id: LEAD_1 } });
  assert.equal(String(seen.notifications[0].lead), LEAD_1);
});

test('leadLinkFor: only the lead\'s agency, agent or super agent get the link', () => {
  const lead = { _id: LEAD_1, agency: { _id: AGENCY }, agent: AGENT, superAgent: null };
  assert.equal(ctrl.leadLinkFor(lead, AGENCY), LEAD_1);
  assert.equal(ctrl.leadLinkFor(lead, { _id: AGENT }), LEAD_1);
  assert.equal(ctrl.leadLinkFor(lead, '9aaaaaaaaaaaaaaaaaaaaaa9'), undefined);
  assert.equal(ctrl.leadLinkFor(lead, null), undefined);
});

test('markAgencyOverridePaid: a clawed-back lead is refused', async (t) => {
  const seen = stubWorld(t, {});
  t.mock.method(Lead, 'findById', async () => leadDoc({ agencyOverrideStatus: 'pending', clawedBackAt: new Date() }));
  const res = await run(ctrl.markAgencyOverridePaid, { params: { id: LEAD_1 } });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: CLAWED_BACK_MESSAGE });
  assert.equal(seen.saves.length, 0);
});

// ── bucket-funded payouts ───────────────────────────────────────────

test('payFromBucketAgent: the bucket pays the same net as today; the agent gets it minus the debt', async (t) => {
  const dues = { [AGENT]: 200 };
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
  const seen = stubWorld(t, dues, { agency });
  const leads = [leadDoc(), leadDoc({ _id: LEAD_2, commission: 300 })];
  let filter;
  t.mock.method(Lead, 'find', async (f) => { filter = f; return leads; });
  const res = await run(ctrl.payFromBucketAgent, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { count: 2, bucketBalance: 4200 });
  assert.equal(filter.clawedBackAt, null);
  assert.deepEqual(seen.bucketWrites, [[AGENCY, { $inc: { bucketBalance: -800 } }, { returnDocument: 'after' }]], 'charged 500 + 300 = 800, as today, with $inc');
  assert.equal(seen.agencySave.mock.callCount(), 0);
  assert.equal(seen.agencyPayouts[0].bucketUsed, 800);
  assert.equal(seen.agencyPayouts[0].totalSelected, 800);
  assert.deepEqual(entries(leads[0]), [{ amount: 300, clawbackDeducted: 200 }]);
  assert.deepEqual(entries(leads[1]), [{ amount: 300, clawbackDeducted: 0 }]);
  assert.deepEqual(seen.saves.map((s) => s.where), [
    { clawedBackAt: null, commissionStatus: 'payable', commission: 500 },
    { clawedBackAt: null, commissionStatus: 'payable', commission: 300 },
  ]);
  assert.equal(dues[AGENT], 0);
  assert.equal(seen.notifications[0].body, '2 commission(s) paid — AED 600 total · AED 200 clawback recovered');
});

// A clawback refund ($inc on the bucket) that lands while the payout runs must
// survive: the bucket is charged with $inc, the agency doc is never saved.
for (const [name, handler, lead] of [
  ['payFromBucketAgent', 'payFromBucketAgent', {}],
  ['payFromBucketFull', 'payFromBucketFull', { status: 'disbursed', commissionStatus: 'pending', agencyPaymentStatus: 'pending' }],
]) {
  test(`${name}: a clawback refund that lands mid-payout is kept (charged with $inc, agency never saved)`, async (t) => {
    const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
    const seen = stubWorld(t, { [AGENT]: 0 }, { agency });
    t.mock.method(Lead, 'find', async () => [leadDoc(lead)]);
    const realLeadSave = Lead.prototype.save;
    t.mock.method(Lead.prototype, 'save', async function save() {
      seen.bucketInDb += 600; // the agency claws back another lead: refund $inc
      return realLeadSave.call(this);
    });
    const res = await run(ctrl[handler], { body: { leadIds: [LEAD_1] } });
    assert.equal(res.statusCode, 200);
    assert.equal(seen.agencySave.mock.callCount(), 0, 'agency document never saved');
    const charge = handler === 'payFromBucketAgent' ? 500 : 800;
    assert.equal(seen.bucketWrites.length, 1);
    assert.deepEqual(seen.bucketWrites[0][1], { $inc: { bucketBalance: -charge } });
    assert.equal(seen.bucketFilters[0].bucketBalance, undefined, 'admin may take the bucket below 0');
    assert.equal(seen.bucketInDb, 5000 + 600 - charge, 'refund kept');
    assert.equal(res.body.bucketBalance, 5000 - charge, 'the balance right after the charge (paid before the leads)');
  });

  test(`${name}: the bucket does not hold the total → admin pays anyway, the bucket goes below 0`, async (t) => {
    const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 300 });
    const seen = stubWorld(t, { [AGENT]: 0 }, { agency });
    t.mock.method(Lead, 'find', async () => [leadDoc(lead)]);
    const res = await run(ctrl[handler], { body: { leadIds: [LEAD_1] } });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const charge = handler === 'payFromBucketAgent' ? 500 : 800;
    assert.equal(seen.bucketInDb, 300 - charge, 'below 0');
    assert.equal(res.body.bucketBalance, 300 - charge);
    assert.ok(seen.saves.length > 0, 'lead paid');
    const label = handler === 'payFromBucketAgent' ? 'agent payout' : 'full settlement';
    const note = seen.notifications.find((n) => String(n.recipient) === AGENCY);
    assert.equal(note.type, 'bucket_request');
    assert.equal(note.title, 'Wallet in Minus');
    assert.equal(note.body, `AED ${charge} taken from your wallet for 1 lead (${label}). Wallet balance: AED ${300 - charge}. Please top up your wallet.`);
  });

  test(`${name}: the agency is told what its wallet paid and the balance left`, async (t) => {
    const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
    const seen = stubWorld(t, { [AGENT]: 0 }, { agency });
    t.mock.method(Lead, 'find', async () => [leadDoc(lead)]);
    const res = await run(ctrl[handler], { body: { leadIds: [LEAD_1] } });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const [charge, left, label] = handler === 'payFromBucketAgent' ? [500, '4,500', 'agent payout'] : [800, '4,200', 'full settlement'];
    const notes = seen.notifications.filter((n) => String(n.recipient) === AGENCY);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].type, 'bucket_request');
    assert.equal(notes[0].title, 'Wallet Used for Payout');
    assert.equal(notes[0].body, `AED ${charge} taken from your wallet for 1 lead (${label}). Wallet balance: AED ${left}`);
  });

  test(`${name}: a lead write fails after the charge → the unpaid part goes back to the bucket, 500`, async (t) => {
    const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
    const seen = stubWorld(t, { [AGENT]: 0 }, { agency });
    t.mock.method(Lead, 'find', async () => [leadDoc(lead)]);
    t.mock.method(Lead.prototype, 'save', async () => { throw new Error('save failed'); });
    const res = await run(ctrl[handler], { body: { leadIds: [LEAD_1] } });
    assert.equal(res.statusCode, 500);
    assert.equal(seen.bucketInDb, 5000, 'charged then given back');
    assert.equal(seen.agencyPayouts.length, 0);
  });
}

test('payFromBucketAgent: a lead clawed back mid-run is skipped and its net goes back to the bucket', async (t) => {
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
  const seen = stubWorld(t, { [AGENT]: 0 }, { agency });
  const leads = [leadDoc(), leadDoc({ _id: LEAD_2, commission: 300 })];
  t.mock.method(Lead, 'find', async () => leads);
  const realLeadSave = Lead.prototype.save;
  t.mock.method(Lead.prototype, 'save', async function save() {
    if (String(this._id) === LEAD_2) throw new mongoose.Error.DocumentNotFoundError('clawed back meanwhile');
    return realLeadSave.call(this);
  });
  const res = await run(ctrl.payFromBucketAgent, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(seen.bucketWrites.map((w) => w[1]), [{ $inc: { bucketBalance: -800 } }, { $inc: { bucketBalance: 300 } }]);
  assert.deepEqual(res.body, { count: 1, bucketBalance: 4500 });
  assert.equal(seen.agencyPayouts[0].bucketUsed, 500);
});

test('payFromBucketFull: the bucket pays the gross as today; the agent gets the net minus the debt', async (t) => {
  const dues = { [AGENT]: 200 };
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
  const seen = stubWorld(t, dues, { agency });
  const leads = [leadDoc({ status: 'disbursed', commissionStatus: 'pending', agencyPaymentStatus: 'pending' })];
  let filter;
  t.mock.method(Lead, 'find', async (f) => { filter = f; return leads; });
  const res = await run(ctrl.payFromBucketFull, { body: { leadIds: [LEAD_1] } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { count: 1, bucketBalance: 4200 });
  assert.equal(filter.clawedBackAt, null);
  assert.deepEqual(seen.bucketWrites, [[AGENCY, { $inc: { bucketBalance: -800 } }, { returnDocument: 'after' }]], 'charged the gross 800, as today, with $inc');
  assert.equal(seen.agencySave.mock.callCount(), 0);
  assert.equal(seen.agencyPayouts[0].bucketUsed, 800);
  assert.deepEqual(entries(leads[0]), [{ amount: 300, clawbackDeducted: 200 }]);
  assert.equal(leads[0].agencyPaymentStatus, 'received');
  assert.deepEqual(seen.saves[0].where, { clawedBackAt: null, commissionStatus: { $in: ['pending', 'none'] }, agencyPaymentStatus: 'pending', commission: 500 });
  assert.equal(dues[AGENT], 0);
});

// ── Agency bills paid from the bucket ────────────────────────────────
// Same rule as the agent payouts above: the bucket only moves with $inc, so a
// clawback refund ($inc) that lands between the read and the write is kept.

const agencyPayoutCtrl = require('../controllers/agencyPayout.controller');

// Reading the agency is the "read" of a read-then-save; the refund lands right after it (once).
function refundAfterAgencyRead(t, seen, agency, refund) {
  const stubbed = User.findById;
  let landed = false;
  t.mock.method(User, 'findById', (id) => {
    const q = stubbed(id);
    if (!landed && String(id) === String(agency._id)) { landed = true; seen.bucketInDb += refund; }
    return q;
  });
}

test('adminPayFromBucket: charges the bucket with $inc; a clawback refund that lands meanwhile is kept', async (t) => {
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
  const seen = stubWorld(t, {}, { agency });
  const leads = [leadDoc({ agencyPaymentStatus: 'pending' }), leadDoc({ _id: LEAD_2, agencyPaymentStatus: 'pending', grossCommission: 300 })];
  t.mock.method(Lead, 'find', async () => leads);
  const updates = [];
  t.mock.method(Lead, 'updateMany', async (...args) => { updates.push(args); return { modifiedCount: 2 }; });
  refundAfterAgencyRead(t, seen, agency, 600);

  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(seen.bucketWrites, [[AGENCY, { $inc: { bucketBalance: -1100 } }, { returnDocument: 'after' }]], 'charged 800 + 300, as today, with $inc');
  assert.equal(seen.agencySave.mock.callCount(), 0, 'agency document never saved');
  assert.equal(seen.bucketInDb, 5000 + 600 - 1100, 'refund kept');
  assert.deepEqual(res.body, { count: 2, bucketBalance: 4500 });
  assert.equal(seen.agencyPayouts[0].bucketUsed, 1100);
  assert.equal(updates[0][1].agencyPaymentStatus, 'received');
});

test('adminPayFromBucket: a commission in % can have three decimals, the wallet never gets them', async (t) => {
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
  const seen = stubWorld(t, {}, { agency });
  t.mock.method(Lead, 'find', async () => [leadDoc({ agencyPaymentStatus: 'pending', grossCommission: 1665.426 })]);
  t.mock.method(Lead, 'updateMany', async () => ({ modifiedCount: 1 }));
  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(seen.bucketWrites.map((w) => w[1]), [{ $inc: { bucketBalance: -1665.43 } }]);
  assert.deepEqual([seen.agencyPayouts[0].totalSelected, seen.agencyPayouts[0].bucketUsed], [1665.43, 1665.43]);
});

test('payFromBucketFull and payFromBucketAgent: the wallet pays in whole fils too', async (t) => {
  for (const [name, left] of [['payFromBucketFull', -1665.43], ['payFromBucketAgent', -833.33]]) {
    const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
    const seen = stubWorld(t, {}, { agency });
    t.mock.method(Lead, 'find', async () => [leadDoc({ productType: 'loan', status: 'disbursed', commissionStatus: 'pending', agencyPaymentStatus: 'pending', grossCommission: 1665.426, commission: 833.331, holdAmount: 0 })]);
    const res = await run(ctrl[name], { body: { leadIds: [LEAD_1] } });
    assert.equal(res.statusCode, 200, `${name} ${JSON.stringify(res.body)}`);
    assert.deepEqual(seen.bucketWrites.map((w) => w[1]), [{ $inc: { bucketBalance: left } }], name);
    t.mock.restoreAll();
  }
});

test('submitPayout: the bucket moves by overage − bucket used with $inc; a clawback refund that lands meanwhile is kept', async (t) => {
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });
  const seen = stubWorld(t, {}, { agency });
  t.mock.method(Lead, 'find', async () => [leadDoc({ agencyPaymentStatus: 'pending' })]);
  t.mock.method(Lead, 'updateMany', async () => ({ modifiedCount: 1 }));
  refundAfterAgencyRead(t, seen, agency, 600);

  // Bill 800: 700 paid + 300 from the bucket → 200 overage back into the bucket. Net −100, as today.
  const res = fakeRes();
  await agencyPayoutCtrl.submitPayout(
    { user: { _id: AGENCY, role: 'agency' }, body: { leadIds: [LEAD_1], amountPaid: 700, bucketUsedAmount: 300, receiptNote: 'r' } },
    res,
  );
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  // The bucket used goes out first (only while it is there), then the overage comes in.
  assert.deepEqual(seen.bucketWrites, [
    [AGENCY, { $inc: { bucketBalance: -300 } }, { returnDocument: 'after' }],
    [AGENCY, { $inc: { bucketBalance: 200 } }, { returnDocument: 'after' }],
  ]);
  assert.deepEqual(seen.bucketFilters.map((f) => f.bucketBalance), [{ $gte: 300 }, undefined]);
  assert.equal(seen.agencySave.mock.callCount(), 0, 'agency document never saved');
  assert.equal(seen.bucketInDb, 5000 + 600 - 100, 'refund kept');
  assert.equal(res.body.bucketBalance, 5500);
  assert.equal(seen.agencyPayouts[0].bucketUsed, 300);
  assert.equal(seen.agencyPayouts[0].bucketAdded, 200);
});

test('submitPayout: the bucket check still uses the balance read (not enough → 400, nothing written)', async (t) => {
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 100 });
  const seen = stubWorld(t, {}, { agency });
  t.mock.method(Lead, 'find', async () => [leadDoc({ agencyPaymentStatus: 'pending' })]);
  const updateMany = t.mock.method(Lead, 'updateMany', async () => ({ modifiedCount: 1 }));
  const res = fakeRes();
  await agencyPayoutCtrl.submitPayout(
    { user: { _id: AGENCY, role: 'agency' }, body: { leadIds: [LEAD_1], amountPaid: 0, bucketUsedAmount: 800 } },
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /Insufficient payment/);
  assert.equal(seen.bucketWrites.length, 0);
  assert.equal(seen.agencySave.mock.callCount(), 0);
  assert.equal(updateMany.mock.callCount(), 0);
});

test('submitPayout: a bill of 1,604.941 is paid with 1,604.94, and nothing is left over', async (t) => {
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 0 });
  const seen = stubWorld(t, {}, { agency });
  t.mock.method(Lead, 'find', async () => [leadDoc({ agencyPaymentStatus: 'pending', grossCommission: 1604.941 })]);
  t.mock.method(Lead, 'updateMany', async () => ({ modifiedCount: 1 }));
  const pay = async (amountPaid) => {
    const res = fakeRes();
    await agencyPayoutCtrl.submitPayout({ user: { _id: AGENCY, role: 'agency' }, body: { leadIds: [LEAD_1], amountPaid, bucketUsedAmount: 0 } }, res);
    return res;
  };
  assert.equal((await pay(1604.93)).statusCode, 400);
  const res = await pay(1604.94);
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  assert.equal(seen.agencyPayouts[0].totalSelected, 1604.94);
  assert.equal(seen.agencyPayouts[0].bucketAdded, 0);
});

// ── submitPayout and clawed-back leads ──────────────────────────────

const agencyUser = { _id: AGENCY, role: 'agency' };
const bucketAgency = () => User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 5000 });

test('submitPayout: every lead read and write requires clawedBackAt: null (bucket-only path)', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  const finds = [];
  t.mock.method(Lead, 'find', (f) => {
    finds.push(f);
    return query(f.agency ? [leadDoc({ agencyPaymentStatus: 'pending' })] : [{ _id: LEAD_1, customerName: 'Claire', agency: AGENCY, agent: AGENT, commission: 500 }]);
  });
  const updates = [];
  t.mock.method(Lead, 'updateMany', async (f, u) => { updates.push([f, u]); return { matchedCount: 1, modifiedCount: 1 }; });
  const res = fakeRes();
  await agencyPayoutCtrl.submitPayout({ user: agencyUser, body: { leadIds: [LEAD_1], amountPaid: 0, bucketUsedAmount: 800 } }, res);
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  assert.ok('clawedBackAt' in finds[0] && finds[0].clawedBackAt === null, 'selection');
  assert.equal(updates.length, 2);
  for (const [f] of updates) assert.ok('clawedBackAt' in f && f.clawedBackAt === null, JSON.stringify(f));
  assert.equal(updates[0][1].agencyPaymentStatus, 'received');
  assert.deepEqual(updates[1][1], { commissionStatus: 'payable' });
  const ready = finds.find((f) => !f.agency);
  assert.ok('clawedBackAt' in ready && ready.clawedBackAt === null, 'Commission Ready only for unclawed leads');
  // The agency is the actor, so only the agent gets it.
  assert.deepEqual(seen.notifications.filter((n) => n.title === 'Commission Ready').map((n) => [String(n.recipient), String(n.lead)]), [[AGENT, LEAD_1]]);
});

test('submitPayout: a lead clawed back between the read and the write is not marked or charged; its share goes to the bucket', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  const leads = [leadDoc({ agencyPaymentStatus: 'pending' }), leadDoc({ _id: LEAD_2, agencyPaymentStatus: 'pending' })]; // gross 800 each
  let reread;
  t.mock.method(Lead, 'find', (f) => {
    if (f.agency) return query(leads);
    reread = f;
    return query([{ _id: LEAD_1 }]); // the other one was clawed back meanwhile
  });
  t.mock.method(Lead, 'updateMany', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  const res = fakeRes();
  await agencyPayoutCtrl.submitPayout({ user: agencyUser, body: { leadIds: [LEAD_1, LEAD_2], amountPaid: 1600, bucketUsedAmount: 0 } }, res);
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  const payout = seen.agencyPayouts[0];
  assert.equal(String(reread.agencyPayout), String(payout._id), 'asks which leads this payment marked');
  assert.deepEqual(payout.leads.map(String), [LEAD_1]);
  assert.equal(payout.totalSelected, 800);
  assert.equal(payout.bucketAdded, 800);
  assert.deepEqual(seen.bucketWrites, [[AGENCY, { $inc: { bucketBalance: 800 } }, { returnDocument: 'after' }]]);
});

test('submitPayout: every selected lead clawed back meanwhile → 400, no bucket move, no payout record', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  t.mock.method(Lead, 'find', (f) => query(f.agency ? [leadDoc({ agencyPaymentStatus: 'pending' })] : []));
  t.mock.method(Lead, 'updateMany', async () => ({ matchedCount: 0, modifiedCount: 0 }));
  const res = fakeRes();
  await agencyPayoutCtrl.submitPayout({ user: agencyUser, body: { leadIds: [LEAD_1], amountPaid: 800, bucketUsedAmount: 0 } }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /clawed back/);
  assert.equal(seen.bucketWrites.length, 0);
  assert.equal(seen.agencyPayouts.length, 0);
});

// ── adminPayFromBucket and clawed-back leads ────────────────────────
// Same rule as submitPayout: never marks a clawed-back lead received, and only
// the leads actually marked are charged to the bucket.

const pendingLeads = () => [
  leadDoc({ status: 'disbursed', commissionStatus: 'pending', agencyPaymentStatus: 'pending' }), // gross 800
  leadDoc({ _id: LEAD_2, customerName: 'Omar', status: 'disbursed', commissionStatus: 'pending', agencyPaymentStatus: 'pending', grossCommission: 300 }),
];

test('adminPayFromBucket: the lead read and every write require clawedBackAt: null', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  const finds = [];
  t.mock.method(Lead, 'find', async (f) => { finds.push(f); return pendingLeads(); });
  const updates = [];
  t.mock.method(Lead, 'updateMany', async (f, u) => { updates.push([f, u]); return { matchedCount: 2, modifiedCount: 2 }; });
  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { count: 2, bucketBalance: 5000 - 1100 });
  assert.equal(finds.length, 1, 'no re-read when every lead was marked');
  assert.ok('clawedBackAt' in finds[0] && finds[0].clawedBackAt === null, 'selection');
  assert.equal(finds[0].agencyPaymentStatus, 'pending');
  assert.equal(updates.length, 2);
  for (const [f] of updates) assert.ok('clawedBackAt' in f && f.clawedBackAt === null, JSON.stringify(f));
  assert.equal(updates[0][1].agencyPaymentStatus, 'received');
  assert.deepEqual(updates[1][1], { commissionStatus: 'payable' });
});

test('adminPayFromBucket: a lead clawed back between the read and the write is not marked, charged or announced', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  let reread;
  t.mock.method(Lead, 'find', (f) => {
    if (f.agencyPaymentStatus) return Promise.resolve(pendingLeads());
    reread = f;
    return query([{ _id: LEAD_1 }]); // the other one was clawed back meanwhile
  });
  const updates = [];
  t.mock.method(Lead, 'updateMany', async (f, u) => { updates.push([f, u]); return { matchedCount: 1, modifiedCount: 1 }; });
  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(String(reread.agencyPayout), String(seen.agencyPayouts[0]._id), 'asks which leads this payment marked');
  assert.deepEqual(res.body, { count: 1, bucketBalance: 4200 });
  assert.deepEqual(seen.bucketWrites.map((w) => w[1]), [
    { $inc: { bucketBalance: -1100 } },
    { $inc: { bucketBalance: 300 } },
  ], 'charged up front, the lead not marked goes back: only the gross of the lead marked is kept');
  assert.equal(seen.bucketInDb, 4200);
  assert.deepEqual(updates[1][0]._id.$in.map(String), [LEAD_1], 'payable flip only on the lead marked');
  const payout = seen.agencyPayouts[0];
  assert.deepEqual(payout.leads.map(String), [LEAD_1]);
  assert.equal(payout.totalSelected, 800);
  assert.equal(payout.bucketUsed, 800);
  const ready = seen.notifications.filter((n) => n.type === 'commission_payable');
  assert.deepEqual([...new Set(ready.map((n) => String(n.lead)))], [LEAD_1]);
});

test('adminPayFromBucket: every selected lead clawed back meanwhile → 400, nothing moves', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  t.mock.method(Lead, 'find', (f) => (f.agencyPaymentStatus ? Promise.resolve(pendingLeads()) : query([])));
  const updates = [];
  t.mock.method(Lead, 'updateMany', async (f, u) => { updates.push([f, u]); return { matchedCount: 0, modifiedCount: 0 }; });
  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /clawed back/);
  assert.equal(updates.length, 1, 'no payable flip');
  assert.equal(seen.bucketInDb, 5000, 'charged up front, all of it given back');
  assert.equal(seen.agencyPayouts.length, 0);
  assert.equal(seen.notifications.length, 0);
});

test('adminPayFromBucket: the bucket does not hold the total → admin pays anyway, the bucket goes below 0', async (t) => {
  const agency = User.hydrate({ _id: AGENCY, role: 'agency', email: 'a@example.com', name: 'A', bucketBalance: 1000 });
  const seen = stubWorld(t, {}, { agency });
  t.mock.method(Lead, 'find', async () => pendingLeads()); // 800 + 300
  const updateMany = t.mock.method(Lead, 'updateMany', async () => ({ matchedCount: 2 }));
  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.ok(updateMany.mock.callCount() > 0, 'leads marked');
  assert.equal(seen.bucketInDb, 1000 - 1100, 'below 0');
  const note = seen.notifications.find((n) => String(n.recipient) === AGENCY && n.type === 'bucket_request');
  assert.equal(note.title, 'Wallet in Minus');
  assert.equal(note.body, 'AED 1,100 taken from your wallet for 2 leads (commission payment). Wallet balance: AED -100. Please top up your wallet.');
});

test('adminPayFromBucket: the lead write fails after the charge → all of it goes back to the bucket, 500', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  t.mock.method(Lead, 'find', async () => pendingLeads());
  t.mock.method(Lead, 'updateMany', async () => { throw new Error('leads down'); });
  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 500);
  assert.equal(seen.bucketInDb, 5000);
  assert.equal(seen.agencyPayouts.length, 0);
});

test('adminPayFromBucket: a clawed-back lead in the selection is refused up front (400, nothing written)', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  // The read requires clawedBackAt: null, so the clawed-back one is not returned.
  t.mock.method(Lead, 'find', async () => [pendingLeads()[0]]);
  const updateMany = t.mock.method(Lead, 'updateMany', async () => ({ matchedCount: 1 }));
  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1, LEAD_2] } });
  assert.equal(res.statusCode, 400);
  assert.equal(updateMany.mock.callCount(), 0);
  assert.equal(seen.bucketWrites.length, 0);
});

// ── Coordinators never get the agent's money ────────────────────────
// createAndEmit copies every notification sent to an agency to its Coordinators
// unless noCoordinatorCopy is set. Money notifications set it.

const COORD = '7aaaaaaaaaaaaaaaaaaaaaa7';
const { createAndEmit } = require('../utils/notify');

// The agency AGENCY has one active Coordinator, COORD.
const withCoordinator = (t) => t.mock.method(User, 'find', (f) => query(
  f.role === 'agency' ? (f._id?.$in || []).filter((id) => String(id) === AGENCY).map((_id) => ({ _id }))
    : f.employeeType === 'coordinator' ? [{ _id: COORD }]
      : [],
));
const recipients = (seen) => seen.notifications.map((n) => String(n.recipient)).sort();

test('control: a notification to the agency without noCoordinatorCopy is copied to its Coordinator', async (t) => {
  const seen = stubWorld(t, {});
  withCoordinator(t);
  await createAndEmit([AGENCY], { type: 'x', title: 'T', body: 'B' }, ADMIN);
  assert.deepEqual(recipients(seen), [AGENCY, COORD].sort());
});

test('Commission Ready (bulkMarkReceived): agency + agent, no Coordinator copy', async (t) => {
  const seen = stubWorld(t, {});
  withCoordinator(t);
  t.mock.method(Lead, 'updateMany', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  t.mock.method(Lead, 'find', () => query([{ _id: LEAD_1, customerName: 'Claire', agency: AGENCY, agent: AGENT, commission: 500 }]));
  const res = await run(ctrl.bulkMarkReceived, { body: { leadIds: [LEAD_1] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(recipients(seen), [AGENCY, AGENT].sort());
  assert.ok(seen.notifications.every((n) => n.title === 'Commission Ready'));
});

test('Commission Ready (adminPayFromBucket): agency + agent, no Coordinator copy', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  withCoordinator(t);
  t.mock.method(Lead, 'find', async () => [pendingLeads()[0]]);
  t.mock.method(Lead, 'updateMany', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  const res = await run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1] } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const ready = seen.notifications.filter((n) => n.type === 'commission_payable');
  assert.deepEqual(ready.map((n) => String(n.recipient)).sort(), [AGENCY, AGENT].sort());
  // The wallet note goes to the agency alone, no Coordinator copy either
  const wallet = seen.notifications.filter((n) => n.type === 'bucket_request');
  assert.deepEqual(wallet.map((n) => String(n.recipient)), [AGENCY]);
});

test('Commission Ready (submitPayout by an Account Access employee): the agency owner gets it, no Coordinator copy', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  withCoordinator(t);
  t.mock.method(Lead, 'find', (f) => (f.agency
    ? Promise.resolve([leadDoc({ agencyPaymentStatus: 'pending' })])
    : query([{ _id: LEAD_1, customerName: 'Claire', agency: AGENCY, agent: AGENT, commission: 500 }])));
  t.mock.method(Lead, 'updateMany', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  const res = fakeRes();
  await agencyPayoutCtrl.submitPayout({
    user: { _id: '8aaaaaaaaaaaaaaaaaaaaaa8', role: 'employee', employeeType: 'account', agency: AGENCY },
    body: { leadIds: [LEAD_1], amountPaid: 0, bucketUsedAmount: 800 },
  }, res);
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  const ready = seen.notifications.filter((n) => n.title === 'Commission Ready').map((n) => String(n.recipient)).sort();
  assert.deepEqual(ready, [AGENCY, AGENT].sort());
});

test('Commission Paid / Hold Released / Referral Bonus Paid to an agency (its own lead): no Coordinator copy', async (t) => {
  const cases = [
    ['markCommissionPaid', { agent: AGENCY }, 'Commission Paid'],
    ['releaseHold', { agent: AGENCY, commissionStatus: 'paid', holdAmount: 200, holdReleased: false }, 'Hold Released'],
    ['markAgencyOverridePaid', { agencyOverrideAgency: AGENCY, agencyOverrideAmount: 50, agencyOverrideStatus: 'pending' }, 'Referral Bonus Paid'],
  ];
  for (const [handler, extra, title] of cases) {
    const seen = stubWorld(t, { [AGENCY]: 0 });
    withCoordinator(t);
    t.mock.method(Lead, 'findById', async () => leadDoc(extra));
    const res = await run(ctrl[handler], { params: { id: LEAD_1 } });
    assert.equal(res.statusCode, 200, `${handler}: ${JSON.stringify(res.body)}`);
    assert.deepEqual(seen.notifications.map((n) => [String(n.recipient), n.title]), [[AGENCY, title]], handler);
  }
});

// ── The same bill paid twice at the same moment ──────────────────────
// A double click, or the agency and admin at once: both requests read the lead
// as unpaid. Only the one that marks it may charge the wallet.

// One lead in a small "database"; updateMany applies only what MongoDB would match.
function oneUnpaidLead(t, inDb = { agencyPaymentStatus: 'pending', agencyPayout: null }) {
  const same = (a, b) => String(a ?? null) === String(b ?? null);
  t.mock.method(Lead, 'updateMany', async (f, u) => {
    const matches = !f.$or || f.$or.some((o) => same(o.agencyPaymentStatus, inDb.agencyPaymentStatus) && same(o.agencyPayout, inDb.agencyPayout));
    if (matches) Object.assign(inDb, u);
    return { matchedCount: matches ? 1 : 0, modifiedCount: matches ? 1 : 0 };
  });
  t.mock.method(Lead, 'find', (f) => {
    if (f.agencyPayout) return query(same(f.agencyPayout, inDb.agencyPayout) ? [{ _id: LEAD_1 }] : []);
    return query([leadDoc({ status: 'disbursed', commissionStatus: 'pending', ...inDb })]);
  });
  return inDb;
}
const payFromWallet = async () => {
  const res = fakeRes();
  await agencyPayoutCtrl.submitPayout({ user: agencyUser, body: { leadIds: [LEAD_1], amountPaid: 0, bucketUsedAmount: 800 } }, res);
  return res;
};

test('submitPayout: the same lead paid from the wallet twice at once → charged once, one payout record', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  oneUnpaidLead(t);
  const answers = await Promise.all([payFromWallet(), payFromWallet()]);
  assert.deepEqual(answers.map((r) => r.statusCode).sort(), [201, 400]);
  assert.match(answers.find((r) => r.statusCode === 400).body.message, /paid or clawed back meanwhile/);
  assert.equal(seen.bucketInDb, 5000 - 800);
  assert.equal(seen.agencyPayouts.length, 1);
});

test('submitPayout: the same transfer sent twice at once → one payout record, no overage into the wallet', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  oneUnpaidLead(t, { agencyPaymentStatus: 'agency_paid', agencyPayout: null });
  const send = async () => {
    const res = fakeRes();
    await agencyPayoutCtrl.submitPayout({ user: agencyUser, body: { leadIds: [LEAD_1], amountPaid: 800 } }, res);
    return res;
  };
  const answers = await Promise.all([send(), send()]);
  assert.deepEqual(answers.map((r) => r.statusCode).sort(), [201, 400]);
  assert.equal(seen.bucketInDb, 5000);
  assert.equal(seen.agencyPayouts.length, 1);
});

test('adminPayFromBucket: the same lead paid twice at once → charged once, one payout record', async (t) => {
  const seen = stubWorld(t, {}, { agency: bucketAgency() });
  oneUnpaidLead(t);
  const pay = () => run(ctrl.adminPayFromBucket, { body: { leadIds: [LEAD_1] } });
  const answers = await Promise.all([pay(), pay()]);
  assert.deepEqual(answers.map((r) => r.statusCode).sort(), [200, 400]);
  assert.equal(seen.bucketInDb, 5000 - 800);
  assert.equal(seen.agencyPayouts.length, 1);
});
