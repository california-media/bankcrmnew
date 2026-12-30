const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const Lead = require('../models/Lead');
const User = require('../models/User');
const mongoose = require('mongoose');
const CardProduct = require('../models/CardProduct');
const Clawback = require('../models/Clawback');
const CreditNote = require('../models/CreditNote');
const Invoice = require('../models/Invoice');
const EmployeeStatus = require('../models/EmployeeStatus');
const Notification = require('../models/Notification');
const LeadDeletionLog = require('../models/LeadDeletionLog');
const commissionService = require('../services/commission.service');
const router = require('../routes/lead.routes');
const leadCtrl = require('../controllers/lead.controller');
const invoiceCtrl = require('../controllers/invoice.controller');
const ctrl = require('../controllers/clawback.controller');
const { creditWallet } = require('../services/clawback.service');

// POST /api/leads/:id/clawback, the clawed-back lead lock, the agency's
// clawback info on GET /leads/:id and invoice suggestions.
// No DB is touched: model statics are stubbed per test (t.mock.method restores them).

const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const AGENT = 'dddddddddddddddddddddddd';
const SUPER = 'ffffffffffffffffffffffff';
const ADMIN = 'eeeeeeeeeeeeeeeeeeeeeeee';
const CARD = 'cccccccccccccccccccccccc';
const LEAD_ID = '5aaaaaaaaaaaaaaaaaaaaaa1';
const AGENCY_USER = { _id: AGENCY, role: 'agency', name: 'Prime Agency', email: 'prime@example.com' };
const ADMIN_USER = { _id: ADMIN, role: 'admin', adminScope: null, name: 'Admin' };
const REASON = 'Customer closed the card';
const NOW = new Date('2026-10-15T10:00:00Z');

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

// Approved 2026-10-01 10:00 Dubai, card period 30 days → allowed until 2026-10-31 23:59:59.999 Dubai.
const leadFields = (extra = {}) => ({
  _id: LEAD_ID,
  leadNumber: 'LD-1',
  customerName: 'Claire Aceberos',
  productType: 'credit_card',
  status: 'approved',
  agency: AGENCY,
  agent: AGENT,
  cardProduct: CARD,
  commission: 400,
  grossCommission: 600,
  commissionStatus: 'paid',
  holdAmount: 0,
  agencyOverrideStatus: 'none',
  agencyOverrideAmount: 0,
  agencyPaymentStatus: 'received',
  statusHistory: [{ status: 'approved', changedAt: new Date('2026-10-01T06:00:00Z') }],
  ...extra,
});
const leadDoc = (extra) => Lead.hydrate(leadFields(extra));

// Awaitable query stub with the builder methods the code chains.
const chainOf = (value) => {
  const q = { select: () => q, lean: () => q, then: (ok, ko) => Promise.resolve(value).then(ok, ko) };
  return q;
};

// Stubs every model call the clawback endpoint makes and records them.
// `wallet`: the clawing agency's bucketBalance / clawbackDue in the DB; User
// writes apply to it the way MongoDB would (conditional $gte filters, $inc).
// `paidInvoices`: what the paid-invoice lookup returns ({ lead } / { leads }).
// `users`: other users in the DB by id ({ role, bucketBalance, clawbackDue }),
// read and written the same way (seen.users[id]); anyone else reads as null.
function stubClawback(t, { found, claimed = found, card = { clawbackDays: 30 }, admins = [ADMIN], lastNote = null, awaiting = null, invoices = [], paidInvoices = [], wallet = {}, users = {} } = {}) {
  const seen = { findOne: [], claim: [], leadUpdate: [], userUpdate: [], userReads: [], clawback: [], creditNote: [], notifications: [], invoiceFind: [], paidInvoiceFind: [], exists: [] };
  seen.wallet = { bucketBalance: 0, clawbackDue: 0, ...wallet };
  seen.users = Object.fromEntries(Object.entries(users).map(([id, u]) => [id, { bucketBalance: 0, clawbackDue: 0, ...u }]));
  const docOf = (id) => (String(id) === AGENCY ? seen.wallet : seen.users[String(id)]);
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  seen.findOneMock = t.mock.method(Lead, 'findOne', async (f) => { seen.findOne.push(f); return found; });
  t.mock.method(CardProduct, 'findById', () => ({ select: async () => card }));
  seen.claimMock = t.mock.method(Lead, 'findOneAndUpdate', async (...args) => { seen.claim.push(args); return claimed; });
  t.mock.method(Lead, 'updateOne', async (...args) => { seen.leadUpdate.push(args); return { acknowledged: true }; });
  t.mock.method(User, 'findById', (id) => {
    seen.userReads.push(String(id));
    return chainOf(docOf(id) ? { _id: String(id), ...docOf(id) } : null);
  });
  t.mock.method(User, 'updateOne', async (...args) => {
    seen.userUpdate.push(args);
    const [filter, update] = args;
    const doc = docOf(filter._id);
    if (doc) {
      const short = Object.entries(filter).some(([k, c]) => c?.$gte !== undefined && doc[k] < c.$gte);
      if (short) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      for (const [k, v] of Object.entries(update.$inc || {})) doc[k] += v;
    }
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  });
  t.mock.method(User, 'findByIdAndUpdate', async (id, update) => {
    seen.userUpdate.push([{ _id: id }, update]);
    const doc = docOf(id);
    if (doc) for (const [k, v] of Object.entries(update.$inc || {})) doc[k] += v;
    return { _id: id, ...doc };
  });
  // creditWallet's one conditional write (debt + wallet together).
  t.mock.method(User, 'findOneAndUpdate', async (filter, update) => {
    const doc = docOf(filter._id);
    if (!doc || Object.entries(filter).some(([k, c]) => c?.$gte !== undefined && doc[k] < c.$gte)) return null;
    seen.userUpdate.push([filter, update]);
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] += v;
    return { _id: String(filter._id), ...doc };
  });
  t.mock.method(Clawback, 'create', async (doc) => { seen.clawback.push(doc); return { _id: '6bbbbbbbbbbbbbbbbbbbbbb1', ...doc, createdAt: NOW }; });
  t.mock.method(CreditNote, 'countDocuments', async () => 4);
  // Highest note number already used this year (null: none).
  t.mock.method(CreditNote, 'findOne', (f) => {
    seen.lastNoteQuery = f;
    const q = { sort: () => q, select: () => q, lean: async () => (lastNote ? { noteNumber: lastNote } : null) };
    return q;
  });
  t.mock.method(CreditNote, 'create', async (doc) => { seen.creditNote.push(doc); return doc; });
  t.mock.method(Lead, 'findById', () => ({ populate: async () => found }));
  t.mock.method(User, 'find', (q) => {
    let rows = [];
    if (q.role === 'admin') rows = admins.map((_id) => ({ _id }));
    if (q.role === 'agency') rows = (q._id?.$in || []).filter((id) => id === AGENCY).map((_id) => ({ _id }));
    const c = { select: () => c, lean: async () => rows };
    return c;
  });
  t.mock.method(Notification, 'insertMany', async (docs) => { seen.notifications.push(...docs); return docs; });
  // Claim missed: is the lead awaiting admin's confirmation of the agency's payment?
  t.mock.method(Lead, 'exists', async (f) => { seen.exists.push(f); return awaiting; });
  // Paid invoices holding the lead (Decision 1 lookup) and unpaid ones (removeClawedBackLead).
  t.mock.method(Invoice, 'find', (f) => {
    if (f.status === 'paid') { seen.paidInvoiceFind.push(f); return chainOf(paidInvoices); }
    seen.invoiceFind.push(f);
    return chainOf(invoices);
  });
  return seen;
}

const runClawback = async (body = { reason: REASON }, user = AGENCY_USER) => {
  const res = fakeRes();
  await ctrl.clawback({ user, params: { id: LEAD_ID }, body }, res);
  return res;
};

const noteTo = (seen, id) => seen.notifications.filter((n) => String(n.recipient) === id);

// ── POST /:id/clawback ─────────────────────────────────────────────

test('route: POST /:id/clawback is agency owner only (Coordinator, Account Access, agents refused)', () => {
  const layer = router.stack.find((l) => l.route?.path === '/:id/clawback' && l.route.methods.post);
  assert.ok(layer, 'route exists');
  const gate = layer.route.stack[0].handle;
  const run = (user) => { const res = fakeRes(); let passed = false; gate({ user }, res, () => { passed = true; }); return { passed, res }; };
  assert.equal(run(AGENCY_USER).passed, true);
  for (const user of [
    { role: 'employee', employeeType: 'coordinator', agency: AGENCY },
    { role: 'employee', employeeType: 'account', agency: AGENCY },
    { role: 'agent' },
    { role: 'admin' },
  ]) {
    const { passed, res } = run(user);
    assert.equal(passed, false, JSON.stringify(user));
    assert.equal(res.statusCode, 403);
  }
  // Registered before the GET /:id catch-all, like the other /:id/... routes
  const idx = (path, method) => router.stack.findIndex((l) => l.route?.path === path && l.route.methods[method]);
  assert.ok(idx('/:id/clawback', 'post') < idx('/:id', 'get'));
});

test('clawback: missing, blank or too long reason → 400, no model call', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: 42 }, undefined]) {
    const res = fakeRes();
    await ctrl.clawback({ user: AGENCY_USER, params: { id: LEAD_ID }, body }, res);
    assert.equal(res.statusCode, 400, String(JSON.stringify(body)));
    assert.deepEqual(res.body, { message: 'Reason is required' });
  }
  const long = await runClawback({ reason: 'x'.repeat(301) });
  assert.equal(long.statusCode, 400);
  assert.match(long.body.message, /300/);
  assert.equal(seen.findOneMock.mock.callCount(), 0);
});

test('clawback: a lead that is not this agency\'s → 404', async (t) => {
  const seen = stubClawback(t, { found: null });
  const res = await runClawback();
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { message: 'Lead not found' });
  assert.deepEqual(seen.findOne, [{ _id: LEAD_ID, agency: AGENCY }]);
});

test('clawback: outside the window → 400 with the window reason, nothing claimed', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ statusHistory: [{ status: 'approved', changedAt: new Date('2026-08-01T06:00:00Z') }] }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: 'The clawback period for this lead has ended' });
  assert.equal(seen.claimMock.mock.callCount(), 0);
});

test('clawback: a loan lead → 400 credit card reason', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ productType: 'loan', cardProduct: null }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: 'Only credit card leads can be clawed back' });
  assert.equal(seen.claimMock.mock.callCount(), 0);
});

test('clawback: a lead already clawed back when read → 409, nothing claimed', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ clawedBackAt: new Date('2026-10-10T00:00:00Z'), commissionStatus: 'clawed_back' }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { message: 'This lead was already clawed back' });
  assert.equal(seen.claimMock.mock.callCount(), 0);
});

test('clawback: the claim loses the race (double tap) → 409, no money moves', async (t) => {
  const seen = stubClawback(t, { found: leadDoc(), claimed: null });
  const res = await runClawback();
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { message: 'This lead was already clawed back' });
  const [filter, update, options] = seen.claim[0];
  assert.equal(String(filter._id), LEAD_ID);
  assert.equal(filter.clawedBackAt, null);
  assert.ok('clawedBackAt' in filter);
  assert.deepEqual(filter.agencyPaymentStatus, { $ne: 'agency_paid' });
  assert.equal(options.timestamps, false);
  assert.deepEqual(update, { $set: { clawedBackAt: NOW, clawbackReason: REASON, clawedBackBy: AGENCY } });
  assert.equal(seen.leadUpdate.length, 0);
  assert.equal(seen.userUpdate.length, 0);
  assert.equal(seen.clawback.length, 0);
  assert.equal(seen.creditNote.length, 0);
});

test('clawback: paid lead → agent owes 400, agency bucket +600, credit note, lead locked without touching updatedAt', async (t) => {
  const lead = leadDoc();
  const seen = stubClawback(t, { found: lead });
  const res = await runClawback({ reason: `  ${REASON}  ` });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));

  // Claim stores the trimmed reason
  assert.equal(seen.claim[0][1].$set.clawbackReason, REASON);

  // Lead money fields in one update, timestamps off
  assert.equal(seen.leadUpdate.length, 1);
  const [lf, lu, lo] = seen.leadUpdate[0];
  assert.equal(String(lf._id), LEAD_ID);
  assert.deepEqual(lu, { $set: { commissionStatus: 'clawed_back', agencyPaymentStatus: 'refunded', holdAmount: 0 } });
  assert.equal(lo.timestamps, false);

  // Agent debt and agency bucket
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u]), [
    [AGENT, { $inc: { clawbackDue: 400 } }],
    [AGENCY, { $inc: { bucketBalance: 600 } }],
  ]);

  // Clawback record
  assert.equal(seen.clawback.length, 1);
  const cb = seen.clawback[0];
  assert.equal(String(cb.lead), LEAD_ID);
  assert.equal(String(cb.agency), AGENCY);
  assert.equal(String(cb.createdBy), AGENCY);
  assert.equal(cb.reason, REASON);
  assert.equal(cb.grossRefunded, 600);
  assert.equal(cb.agencyPaid, true);
  assert.equal(cb.agencyNetted, 0, 'the agent\'s debt is not netted from the agency\'s refund');
  assert.equal(String(cb.agent), AGENT);
  assert.equal(cb.agentDebt, 400);
  assert.equal(cb.agentLost, 0);
  assert.equal(cb.agentHoldCancelled, 0);

  // Credit note for the refund
  assert.equal(seen.creditNote.length, 1);
  const cn = seen.creditNote[0];
  assert.equal(cn.amount, 600);
  assert.equal(cn.status, 'settled');
  assert.equal(String(cn.agency), AGENCY);
  assert.equal(String(cn.lead), LEAD_ID);
  assert.equal(String(cn.createdBy), AGENCY);
  assert.ok(cn.reason.startsWith('Clawback '));
  assert.equal(cn.reason, `Clawback LD-1: ${REASON}`);
  assert.equal(cn.noteNumber, `CN-${NOW.getFullYear()}-0005`);

  // Notifications
  const toAgent = noteTo(seen, AGENT);
  assert.equal(toAgent.length, 1);
  assert.equal(toAgent[0].type, 'reward_clawed_back');
  assert.equal(toAgent[0].title, 'Reward Clawed Back');
  assert.equal(toAgent[0].body, `Reward of AED 400 for Claire Aceberos was clawed back. ${REASON}`);
  const toAgency = noteTo(seen, AGENCY);
  assert.equal(toAgency.length, 1);
  assert.equal(toAgency[0].type, 'reward_clawed_back');
  assert.equal(toAgency[0].title, 'Clawback Done');
  assert.equal(toAgency[0].body, 'Claire Aceberos — AED 600 added to your wallet');
  const toAdmin = noteTo(seen, ADMIN);
  assert.equal(toAdmin.length, 1);
  assert.equal(toAdmin[0].title, 'Clawback');
  assert.equal(toAdmin[0].body, `Prime Agency clawed back LD-1 (Claire Aceberos). ${REASON}`);
  assert.ok(seen.notifications.every((n) => String(n.lead) === LEAD_ID));

  // Response: the re-read lead + the record, without the agent's money (D17)
  assert.equal(res.body.lead, lead);
  assert.equal(res.body.clawback.grossRefunded, 600);
  assert.equal(res.body.clawback.reason, REASON);
  for (const k of ['agent', 'agentDebt', 'agentLost', 'agentHoldCancelled', 'overrideRecipient', 'overrideDebt', 'overrideLost']) {
    assert.equal(k in res.body.clawback, false, k);
  }
});

test('clawback: paid with an unreleased hold → hold cancelled, debt is what the agent received', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ holdAmount: 100, holdReleased: false }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u])[0], [AGENT, { $inc: { clawbackDue: 300 } }]);
  assert.equal(seen.clawback[0].agentHoldCancelled, 100);
  assert.equal(seen.clawback[0].agentDebt, 300);
  assert.equal(seen.leadUpdate[0][1].$set.holdAmount, 0);
});

test('clawback: no agent on the lead (Review Focus 3) → no User.updateOne for a null id, agency still refunded', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agent: null, commissionStatus: 'none' }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u]), [[AGENCY, { $inc: { bucketBalance: 600 } }]]);
  assert.ok(seen.userUpdate.every(([f]) => f._id != null));
  assert.equal(seen.clawback[0].agent, null);
  assert.equal(seen.clawback[0].grossRefunded, 600);
  assert.equal(seen.creditNote.length, 1);
  assert.equal(seen.notifications.filter((n) => n.title === 'Reward Clawed Back').length, 0);
});

test('clawback: unpaid lead → taken off the bill, no bucket credit, no credit note, agent loses the pending reward', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.leadUpdate[0][1], { $set: { commissionStatus: 'clawed_back', agencyPaymentStatus: 'cancelled', holdAmount: 0 } });
  assert.equal(seen.userUpdate.length, 0);
  assert.equal(seen.creditNote.length, 0);
  assert.equal(seen.clawback[0].grossRefunded, 0);
  assert.equal(seen.clawback[0].agencyPaid, false);
  assert.equal(seen.clawback[0].agencyNetted, 0);
  assert.equal(seen.clawback[0].agentLost, 400);
  assert.equal(seen.clawback[0].agentDebt, 0);
  assert.equal(noteTo(seen, AGENCY)[0].body, 'Claire Aceberos — taken off your bill');
  assert.equal(noteTo(seen, AGENT)[0].body, `Reward of AED 400 for Claire Aceberos was clawed back. ${REASON}`);
});

test('clawback: override already paid to a super agent → super agent owes it and is notified', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ agencyOverrideAgency: SUPER, agencyOverrideAmount: 100, agencyOverrideStatus: 'paid' }),
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(seen.leadUpdate[0][1].$set.agencyOverrideStatus, 'clawed_back');
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u]), [
    [AGENT, { $inc: { clawbackDue: 400 } }],
    [SUPER, { $inc: { clawbackDue: 100 } }],
    [AGENCY, { $inc: { bucketBalance: 600 } }],
  ]);
  assert.equal(String(seen.clawback[0].overrideRecipient), SUPER);
  assert.equal(seen.clawback[0].overrideDebt, 100);
  const toSuper = noteTo(seen, SUPER);
  assert.equal(toSuper.length, 1);
  assert.equal(toSuper[0].body, `Reward of AED 100 for Claire Aceberos was clawed back. ${REASON}`);
});

test('clawback: unpaid lead whose override was already paid to this agency → the agency owes the override', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending', agencyOverrideAgency: AGENCY, agencyOverrideAmount: 50, agencyOverrideStatus: 'paid' }),
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u]), [[AGENCY, { $inc: { clawbackDue: 50 } }]]);
  assert.equal(seen.clawback[0].grossRefunded, 0);
  assert.equal(seen.clawback[0].overrideDebt, 50);
  assert.equal(seen.creditNote.length, 0);
  // The agency is the actor, so "Reward Clawed Back" skips it: Clawback Done tells it what it owes.
  const toAgency = noteTo(seen, AGENCY);
  assert.equal(toAgency.length, 1);
  assert.equal(toAgency[0].title, 'Clawback Done');
  assert.equal(toAgency[0].body, 'Claire Aceberos — taken off your bill — you owe AED 50; it will be taken from your wallet as money comes in');
  assert.equal(seen.clawback[0].agencyTakenFromWallet, 0, 'an empty wallet covers nothing');
});

test('clawback: a step after the claim fails → 500 with the message (claim keeps it from running twice)', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  t.mock.method(Clawback, 'create', async () => { throw new Error('write failed'); });
  t.mock.method(console, 'error', () => {});
  const res = await runClawback();
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { message: 'write failed' });
  assert.equal(seen.claim.length, 1);
});

// ── Awaiting admin, own lead, released hold, links, invoices ───────

const WAIT = { message: 'Wait until admin confirms your payment for this lead' };

test('clawback: the agency paid but admin has not confirmed (agency_paid) → 400, nothing claimed', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agencyPaymentStatus: 'agency_paid' }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, WAIT);
  assert.equal(seen.claimMock.mock.callCount(), 0);
  assert.equal(seen.userUpdate.length, 0);
  assert.equal(seen.clawback.length, 0);
});

test('clawback: the agency pays between the read and the claim → 400 wait, no money moves', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }),
    claimed: null,
    awaiting: { _id: LEAD_ID },
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, WAIT);
  assert.equal(String(seen.exists[0]._id), LEAD_ID);
  assert.equal(seen.exists[0].agencyPaymentStatus, 'agency_paid');
  assert.equal(seen.leadUpdate.length, 0);
  assert.equal(seen.userUpdate.length, 0);
  assert.equal(seen.clawback.length, 0);
  assert.equal(seen.creditNote.length, 0);
});

test('clawback: the agency\'s own lead → what it was paid as the agent is netted against its refund', async (t) => {
  // commission 400 paid to the agency itself, gross 600 received → refund 200, nothing owed
  const seen = stubClawback(t, { found: leadDoc({ agent: AGENCY }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u]), [[AGENCY, { $inc: { bucketBalance: 200 } }]]);
  const cb = seen.clawback[0];
  assert.equal(String(cb.agent), AGENCY);
  assert.equal(cb.grossRefunded, 200);
  assert.equal(cb.agentDebt, 0);
  assert.equal(cb.agencyPaid, true);
  assert.equal(cb.agencyNetted, 400);
  assert.equal(seen.creditNote[0].amount, 200);
  assert.equal(res.body.clawback.grossRefunded, 200);
  const toAgency = noteTo(seen, AGENCY);
  assert.deepEqual(toAgency.map((n) => [n.title, n.body]), [['Clawback Done', 'Claire Aceberos — AED 200 added to your wallet']]);
});

test('clawback: the agency\'s own lead, reward bigger than the refund → the rest is the agency\'s debt and it is told', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agent: AGENCY, commission: 700 }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u]), [[AGENCY, { $inc: { clawbackDue: 100 } }]]);
  assert.equal(seen.leadUpdate[0][1].$set.agencyPaymentStatus, 'refunded');
  assert.equal(seen.clawback[0].grossRefunded, 0);
  assert.equal(seen.clawback[0].agentDebt, 100);
  assert.equal(seen.clawback[0].agencyPaid, true);
  assert.equal(seen.clawback[0].agencyNetted, 600);
  assert.equal(seen.creditNote.length, 0);
  assert.equal(
    noteTo(seen, AGENCY)[0].body,
    'Claire Aceberos — clawed back, your reward on it was taken from the refund — you owe AED 100; it will be taken from your wallet as money comes in',
  );
});

test('clawback: a released hold stays on the lead; the agent owes the whole commission', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ holdAmount: 100, holdReleased: true }) });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.leadUpdate[0][1], { $set: { commissionStatus: 'clawed_back', agencyPaymentStatus: 'refunded' } });
  assert.equal(seen.clawback[0].agentHoldCancelled, 0);
  assert.equal(seen.clawback[0].agentDebt, 400);
});

test('clawback: a referral agency (not the lead\'s agency) gets its note without the lead link (it cannot open it)', async (t) => {
  const REFERRAL = '9aaaaaaaaaaaaaaaaaaaaaa9';
  const seen = stubClawback(t, {
    found: leadDoc({ agencyOverrideAgency: REFERRAL, agencyOverrideAmount: 100, agencyOverrideStatus: 'paid' }),
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  const toReferral = noteTo(seen, REFERRAL);
  assert.equal(toReferral.length, 1);
  assert.equal(toReferral[0].title, 'Reward Clawed Back');
  assert.equal(toReferral[0].lead, undefined);
  assert.equal(String(noteTo(seen, AGENT)[0].lead), LEAD_ID);
});

test('clawback: the lead\'s super agent keeps the lead link (it can open the lead)', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ superAgent: SUPER, agencyOverrideAgency: SUPER, agencyOverrideAmount: 100, agencyOverrideStatus: 'paid' }),
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(String(noteTo(seen, SUPER)[0].lead), LEAD_ID);
});

test('clawback: the lead is taken off its unpaid invoices', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(seen.invoiceFind.length, 1);
  const f = seen.invoiceFind[0];
  assert.equal(f.status, 'unpaid');
  assert.deepEqual(f.$or.map((c) => [Object.keys(c)[0], String(Object.values(c)[0])]), [['lead', LEAD_ID], ['leads', LEAD_ID]]);
});

test('clawback: an invoice error is logged, never a failed clawback', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  t.mock.method(Invoice, 'find', (f) => {
    if (f.status === 'paid') return chainOf([]);
    return chainOf(Promise.reject(new Error('invoices down')));
  });
  const logged = [];
  t.mock.method(console, 'error', (...args) => { logged.push(args.map(String).join(' ')); });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(seen.creditNote.length, 1);
  assert.equal(noteTo(seen, AGENCY).length, 1);
  assert.ok(logged.some((l) => l.includes(LEAD_ID) && l.includes('invoices down')), logged.join('\n'));
});

// ── The credit note ────────────────────────────────────────────────
// Money has already moved when the credit note is written: a failure there must
// not turn the clawback into a 500 (a retry would then get 409 and nobody would
// be told). Notifications go out first; the note is retried on a taken number.

const duplicateKey = () => Object.assign(new Error('E11000 duplicate key error collection: creditnotes index: noteNumber_1'), { code: 11000 });

test('credit note: a taken number (E11000) → retried with the next number, clawback 200', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  const tried = [];
  t.mock.method(CreditNote, 'create', async (doc) => {
    tried.push(doc.noteNumber);
    if (tried.length === 1) throw duplicateKey();
    seen.creditNote.push(doc);
    return doc;
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(tried, ['CN-2026-0005', 'CN-2026-0006']);
  assert.equal(seen.creditNote.length, 1);
  assert.equal(seen.creditNote[0].amount, 600);
});

test('credit note: numbered after the highest number of this year when notes were deleted', async (t) => {
  const seen = stubClawback(t, { found: leadDoc(), lastNote: 'CN-2026-0009' });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(seen.creditNote[0].noteNumber, 'CN-2026-0010');
  assert.ok(seen.lastNoteQuery.noteNumber, 'looks up the highest CN-2026- number');
});

test('credit note: keeps failing → clawback still 200, everyone notified, error logged with lead and amount', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  const create = t.mock.method(CreditNote, 'create', async () => { throw duplicateKey(); });
  const logged = [];
  t.mock.method(console, 'error', (...args) => { logged.push(args.map(String).join(' ')); });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.clawback.grossRefunded, 600);
  assert.equal(create.mock.callCount(), 5, 'up to 5 tries');
  assert.equal(noteTo(seen, AGENT).length, 1);
  assert.equal(noteTo(seen, AGENCY).length, 1);
  assert.equal(noteTo(seen, ADMIN).length, 1);
  assert.ok(logged.some((l) => l.includes(LEAD_ID) && l.includes('600')), logged.join('\n'));
});

test('credit note: any other error → not retried, clawback still 200 and logged', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  const create = t.mock.method(CreditNote, 'create', async () => { throw new Error('validation failed'); });
  const logged = [];
  t.mock.method(console, 'error', (...args) => { logged.push(args.map(String).join(' ')); });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(noteTo(seen, AGENT).length, 1);
  assert.ok(logged.some((l) => l.includes(LEAD_ID)));
});

// ── The lock ───────────────────────────────────────────────────────

const clawedLead = (extra) => leadDoc({
  clawedBackAt: new Date('2026-10-10T00:00:00Z'),
  clawbackReason: REASON,
  commissionStatus: 'clawed_back',
  agencyPaymentStatus: 'refunded',
  ...extra,
});

// Lets a handler run to the end without a DB if the lock is missing.
function stubLeadWrites(t, lead) {
  t.mock.method(Lead, 'findById', async () => lead);
  t.mock.method(Lead, 'findOne', async () => lead);
  const save = t.mock.method(Lead.prototype, 'save', async function save() { return this; });
  t.mock.method(Lead.prototype, 'populate', async function populate() { return this; });
  t.mock.method(commissionService, 'recalcOnStatusChange', async (l) => l);
  t.mock.method(commissionService, 'resolveCommissions', async () => ({ receivable: 0, payable: 0, agencyOverride: 0, agencyOverrideAgency: null }));
  t.mock.method(EmployeeStatus, 'findOne', async () => null);
  t.mock.method(EmployeeStatus, 'findById', () => ({ select: async () => null }));
  t.mock.method(CardProduct, 'findById', async () => null);
  t.mock.method(User, 'find', () => { const c = { select: () => c, lean: async () => [] }; return c; });
  t.mock.method(Notification, 'insertMany', async (docs) => docs);
  return save;
}

const LOCKED = { message: 'This lead was clawed back' };

test('lock: updateStatus on a clawed-back lead → 400, nothing saved', async (t) => {
  const save = stubLeadWrites(t, clawedLead());
  const res = fakeRes();
  await leadCtrl.updateStatus({ user: ADMIN_USER, params: { id: LEAD_ID }, body: { status: 'disbursed' } }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, LOCKED);
  assert.equal(save.mock.callCount(), 0);
});

test('lock: undoApproval on a clawed-back lead → 400', async (t) => {
  const save = stubLeadWrites(t, clawedLead());
  const res = fakeRes();
  await leadCtrl.undoApproval({ user: AGENCY_USER, params: { id: LEAD_ID }, body: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, LOCKED);
  assert.equal(save.mock.callCount(), 0);
});

test('lock: updateLoanAmount on a clawed-back lead → 400', async (t) => {
  const save = stubLeadWrites(t, clawedLead());
  const res = fakeRes();
  await leadCtrl.updateLoanAmount({ user: AGENCY_USER, params: { id: LEAD_ID }, body: { loanAmount: 1000 } }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, LOCKED);
  assert.equal(save.mock.callCount(), 0);
});

test('lock: updateProduct on a clawed-back lead → 400', async (t) => {
  const save = stubLeadWrites(t, clawedLead());
  const res = fakeRes();
  await leadCtrl.updateProduct({ user: ADMIN_USER, params: { id: LEAD_ID }, body: { bank: CARD, productId: CARD } }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, LOCKED);
  assert.equal(save.mock.callCount(), 0);
});

test('lock: setAgentCommission on a clawed-back lead → 400', async (t) => {
  const save = stubLeadWrites(t, clawedLead());
  const res = fakeRes();
  await leadCtrl.setAgentCommission({ user: ADMIN_USER, params: { id: LEAD_ID }, body: { agentCommissionType: 'fixed', agentCommissionValue: 500 } }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, LOCKED);
  assert.equal(save.mock.callCount(), 0);
});

test('lock: adminDeleteLead refuses a clawed-back lead, also one that was never paid', async (t) => {
  for (const extra of [{}, { agencyPaymentStatus: 'cancelled' }]) {
    const lead = clawedLead(extra);
    stubLeadWrites(t, lead);
    const logged = t.mock.method(LeadDeletionLog, 'create', async (d) => d);
    const deleted = t.mock.method(Lead, 'deleteOne', async () => ({ deletedCount: 1 }));
    const res = fakeRes();
    await leadCtrl.adminDeleteLead({ user: ADMIN_USER, params: { id: LEAD_ID } }, res);
    assert.equal(res.statusCode, 400, JSON.stringify(extra));
    assert.deepEqual(res.body, LOCKED);
    assert.equal(deleted.mock.callCount(), 0);
    assert.equal(logged.mock.callCount(), 0);
  }
});

// Every milestone handler (hand-written and makeMilestoneHandler-made) is locked:
// no save, no "completed" notification to the agent.
const MILESTONE_HANDLERS = [
  'updateCpv', 'updateActivate', 'updateSpend', 'updatePdcChq',
  'updateFreshAccountOpen', 'updateFreshStl', 'updateBuyoutAccountOpen', 'updateBuyoutLlReceived',
  'updateBuyoutMcSubmitted', 'updateBuyoutClReceived', 'updateBuyoutStl', 'updateSmeAccountOpen',
  'updateSmeBuyoutAccountOpen', 'updateSmeBuyoutLl', 'updateSmeBuyoutMc', 'updateSmeBuyoutCl',
  'updatePosPdc', 'updatePosDda',
  // makeMilestoneHandler
  'updatePosLoanAccountOpen', 'updateCarLoanRegistration', 'updateMortgageNewDocs', 'updateMortgageNewEvaluation',
  'updateMortgageNewRegistration', 'updateMortgageBuyoutDocs', 'updateMortgageBuyoutEvaluation', 'updateMortgageBuyoutLl',
  'updateMortgageBuyoutMc', 'updateMortgageBuyoutCl', 'updateMortgageBuyoutRegistration', 'updateBusinessAccountOpen',
  'updateBusinessAccountFundCredited', 'updateCurrentAccountOpen', 'updateCurrentAccountSalaryCredited',
  'updateSavingsAccountOpen', 'updateSavingsFundCredited',
];

for (const name of MILESTONE_HANDLERS) {
  test(`lock: ${name} on a clawed-back lead → 400, nothing saved, nobody notified`, async (t) => {
    assert.equal(typeof leadCtrl[name], 'function', name);
    const save = stubLeadWrites(t, clawedLead());
    const notes = t.mock.method(Notification, 'insertMany', async (docs) => docs);
    for (const user of [AGENCY_USER, ADMIN_USER, { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType: 'coordinator', agency: AGENCY }]) {
      const res = fakeRes();
      await leadCtrl[name]({ user, params: { id: LEAD_ID }, body: { note: 'done' } }, res);
      assert.equal(res.statusCode, 400, `${name} as ${user.role}`);
      assert.deepEqual(res.body, LOCKED);
    }
    assert.equal(save.mock.callCount(), 0);
    assert.equal(notes.mock.callCount(), 0);
  });
}

test('lock: recalcOnStatusChange leaves a clawed-back lead as it is', async () => {
  const lead = clawedLead({ status: 'rejected' });
  const out = await commissionService.recalcOnStatusChange(lead);
  assert.equal(out, lead);
  assert.equal(out.commissionStatus, 'clawed_back');
  assert.equal(out.commission, 400);
  assert.equal(out.grossCommission, 600);
});

test('lock: Excel import skips a clawed-back lead with an error row', async (t) => {
  const lead = clawedLead();
  const save = stubLeadWrites(t, lead);
  t.mock.method(Lead, 'findOne', async (q) => (q.leadNumber === 'LD-1' ? lead : null));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ 'Lead No': 'LD-1', 'Lead Status': 'disbursed', Remarks: 'x' }]), 'Leads');
  const res = fakeRes();
  await leadCtrl.importLeads({ user: AGENCY_USER, file: { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.updated, 0);
  assert.equal(res.body.failed.length, 1);
  assert.equal(res.body.failed[0].row, 2);
  assert.match(res.body.failed[0].reason, /This lead was clawed back/);
  assert.equal(save.mock.callCount(), 0);
  assert.equal(lead.status, 'approved');
});

// ── GET /:id (agency) ──────────────────────────────────────────────

// `paidInvoices`: what the paid-invoice lookup returns; `bucketBalance`: the agency's wallet now.
function stubGetOne(t, lead, { paidInvoices = [], bucketBalance = 0, clawbackDue } = {}) {
  const pops = [];
  const q = { populate: (...a) => { pops.push(a); return q; }, then: (ok, ko) => Promise.resolve(lead).then(ok, ko) };
  t.mock.method(Lead, 'findOne', () => q);
  pops.invoiceFind = [];
  pops.userReads = [];
  t.mock.method(Invoice, 'find', (f) => { pops.invoiceFind.push(f); return chainOf(paidInvoices); });
  t.mock.method(User, 'findById', (id) => { pops.userReads.push(String(id)); return chainOf({ _id: id, bucketBalance, clawbackDue }); });
  return pops;
}

const detailLead = (extra = {}) => {
  const fields = leadFields({
    agent: { _id: AGENT, name: 'Agent A' },
    cardProduct: { _id: CARD, name: 'Titanium', clawbackDays: 30, clawbackMonths: 0 },
    ...extra,
  });
  return { ...fields, toObject: () => ({ ...fields }) };
};

test('getOne (agency): clawback info with own refund only, no agent amounts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const pops = stubGetOne(t, detailLead());
  const res = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.clawback, {
    allowed: true,
    until: '2026-10-31T19:59:59.999Z',
    refund: 600,
    paidByAgency: true,
    owe: 0,
    netted: 0,
    fromWallet: 0,
    refundToDebt: 0,
  });
  assert.equal('reason' in res.body.clawback, false, 'no reason while allowed');
  assert.equal(res.body.clawback.allowed, true);
  assert.equal(res.body.clawback.refund, 600);
  assert.equal('agentAmount' in res.body.clawback, false);
  const cardPop = pops.map(([p]) => p).find((p) => p?.path === 'cardProduct');
  assert.match(cardPop.select, /\bclawbackDays\b/);
  assert.match(cardPop.select, /\bclawbackMonths\b/);
});

test('getOne (agency): not paid yet → paidByAgency false; period over → allowed false with until', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-15T10:00:00Z') });
  stubGetOne(t, detailLead({ agencyPaymentStatus: 'pending' }));
  const res = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
  assert.deepEqual(res.body.clawback, {
    allowed: false, until: '2026-10-31T19:59:59.999Z', refund: 0, paidByAgency: false, owe: 0, netted: 0, fromWallet: 0, refundToDebt: 0,
    reason: 'The clawback period for this lead has ended',
  });
});

test('getOne (agency): a clawed-back lead → allowed false, until null', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  stubGetOne(t, detailLead({ clawedBackAt: new Date('2026-10-10T00:00:00Z'), commissionStatus: 'clawed_back', agencyPaymentStatus: 'refunded' }));
  const res = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
  assert.equal(res.body.clawback.allowed, false);
  assert.equal(res.body.clawback.until, null);
  assert.equal('reason' in res.body.clawback, false, 'already clawed back: no reason note');
});

test('getOne (agency): its own lead → netted = its reward kept from the refund, owe = what the refund could not cover', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const own = { agent: { _id: AGENCY, name: 'Prime Agency' } };
  stubGetOne(t, detailLead(own));
  const covered = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, covered);
  assert.deepEqual(
    [covered.body.clawback.refund, covered.body.clawback.netted, covered.body.clawback.owe],
    [200, 400, 0],
  );

  stubGetOne(t, detailLead({ ...own, commission: 700 }));
  const short = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, short);
  assert.deepEqual([short.body.clawback.refund, short.body.clawback.netted, short.body.clawback.owe], [0, 600, 100]);

  // Never paid: nothing to net against, the whole reward would be owed.
  stubGetOne(t, detailLead({ ...own, agencyPaymentStatus: 'pending' }));
  const unpaid = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, unpaid);
  assert.deepEqual([unpaid.body.clawback.refund, unpaid.body.clawback.netted, unpaid.body.clawback.owe], [0, 0, 400]);
});

test('getOne (agency): an override it was paid is netted too; another agent\'s debt never shows (D17)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  stubGetOne(t, detailLead({ agencyOverrideAgency: { _id: AGENCY }, agencyOverrideAmount: 100, agencyOverrideStatus: 'paid' }));
  const res = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
  // gross 600 − override 100 kept; the agent's 400 debt is the agent's, not in owe
  assert.deepEqual([res.body.clawback.refund, res.body.clawback.netted, res.body.clawback.owe], [500, 100, 0]);
});

test('Owner lead list: rows carry owe / netted too', async (t) => {
  const row = { ...leadFields({ agent: AGENCY, commission: 700, cardProduct: { _id: CARD, clawbackDays: 30 } }) };
  t.mock.method(Lead, 'find', () => {
    const q = { populate: () => q, sort: async () => [{ ...row, toObject: () => ({ ...row }) }] };
    return q;
  });
  t.mock.method(Invoice, 'find', () => chainOf([]));
  t.mock.method(User, 'findById', () => chainOf({ bucketBalance: 0 }));
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: AGENCY_USER }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body[0].clawback.refund, res.body[0].clawback.netted, res.body[0].clawback.owe], [0, 600, 100]);
});

test('getOne (agent / admin / agency employees): no clawback object', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  for (const user of [
    { _id: AGENT, role: 'agent' },
    ADMIN_USER,
    { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType: 'coordinator', agency: AGENCY },
    { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', role: 'employee', employeeType: 'account', agency: AGENCY },
  ]) {
    stubGetOne(t, detailLead());
    const res = fakeRes();
    await leadCtrl.getOne({ user, params: { id: LEAD_ID } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal('clawback' in res.body, false, `${user.role} ${user.employeeType || ''}`);
  }
});

// ── Invoices ───────────────────────────────────────────────────────

test('suggestFromLeads: clawed-back leads are not suggested for new invoices', async (t) => {
  t.mock.method(Invoice, 'distinct', async () => []);
  let filter;
  const chain = { populate: () => chain, select: () => chain, sort: () => chain, limit: async () => [] };
  t.mock.method(Lead, 'find', (f) => { filter = f; return chain; });
  const res = fakeRes();
  await invoiceCtrl.suggestFromLeads({ user: ADMIN_USER, query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok('clawedBackAt' in filter);
  assert.equal(filter.clawedBackAt, null);
});

// ── Decision 1: a paid invoice counts as the agency having paid ─────

test('clawback: lead on a paid invoice, agencyPaymentStatus still pending → refunded like a paid lead', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }),
    paidInvoices: [{ _id: 'inv1', lead: LEAD_ID }],
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  // The lookup: paid invoices of this agency holding the lead as `lead` or in
  // `leads`; before the claim (agency_paid guard) and again after it (the plan).
  assert.equal(seen.paidInvoiceFind.length, 2);
  for (const f of seen.paidInvoiceFind) {
    assert.deepEqual(f.$or.map((c) => [Object.keys(c)[0], Object.values(c)[0].$in.map(String)]), [['lead', [LEAD_ID]], ['leads', [LEAD_ID]]]);
    assert.equal(String(f.agency), AGENCY);
  }
  assert.equal(seen.claim.length, 1, 'looked up before the claim, then claimed');
  assert.deepEqual(seen.leadUpdate[0][1], { $set: { commissionStatus: 'clawed_back', agencyPaymentStatus: 'refunded', holdAmount: 0 } });
  assert.deepEqual(seen.userUpdate.map(([u, x]) => [String(u._id), x]), [[AGENCY, { $inc: { bucketBalance: 600 } }]]);
  assert.equal(seen.wallet.bucketBalance, 600);
  assert.equal(seen.clawback[0].grossRefunded, 600);
  assert.equal(seen.clawback[0].agencyPaid, true);
  assert.equal(seen.clawback[0].agentLost, 400, 'the agent never got the pending reward');
  assert.equal(seen.creditNote.length, 1);
  assert.equal(seen.creditNote[0].amount, 600);
  assert.equal(noteTo(seen, AGENCY)[0].body, 'Claire Aceberos — AED 600 added to your wallet');
  // Unpaid-invoice cleanup still runs; the paid invoice is never touched.
  assert.equal(seen.invoiceFind.length, 1);
  assert.equal(seen.invoiceFind[0].status, 'unpaid');
});

test('clawback: lead in the `leads` array of a paid invoice counts too', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }),
    paidInvoices: [{ _id: 'inv2', leads: ['5aaaaaaaaaaaaaaaaaaaaaa9', LEAD_ID] }],
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(seen.leadUpdate[0][1].$set.agencyPaymentStatus, 'refunded');
  assert.equal(seen.clawback[0].grossRefunded, 600);
  assert.equal(seen.creditNote.length, 1);
});

test('clawback: paid invoice AND received → refunded once', async (t) => {
  const seen = stubClawback(t, { found: leadDoc(), paidInvoices: [{ lead: LEAD_ID }] });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.userUpdate.map(([u, x]) => [String(u._id), x]), [
    [AGENT, { $inc: { clawbackDue: 400 } }],
    [AGENCY, { $inc: { bucketBalance: 600 } }],
  ]);
  assert.equal(seen.clawback[0].grossRefunded, 600);
  assert.equal(seen.creditNote.length, 1);
});

test('clawback: the agency\'s own lead on a paid invoice → usual netting of its reward', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ agent: AGENCY, agencyPaymentStatus: 'pending' }),
    paidInvoices: [{ lead: LEAD_ID }],
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(seen.clawback[0].grossRefunded, 200);
  assert.equal(seen.clawback[0].agencyNetted, 400);
  assert.equal(seen.clawback[0].agentDebt, 0);
  assert.equal(seen.wallet.clawbackDue, 0);
});

test('clawback: no paid invoice → an unpaid lead is still taken off the bill', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }), paidInvoices: [] });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(seen.leadUpdate[0][1].$set.agencyPaymentStatus, 'cancelled');
  assert.equal(seen.clawback[0].agencyPaid, false);
  assert.equal(seen.creditNote.length, 0);
});

test('clawback: the paid-invoice lookup fails → 500 before the claim, nothing moves', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  t.mock.method(Invoice, 'find', () => chainOf(Promise.reject(new Error('invoices down'))));
  const res = await runClawback();
  assert.equal(res.statusCode, 500);
  assert.equal(seen.claim.length, 0);
  assert.equal(seen.userUpdate.length, 0);
});

test('getOne (agency): a lead on a paid invoice previews as paid (refund, paidByAgency, owe, netted)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const pops = stubGetOne(t, detailLead({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }), { paidInvoices: [{ lead: LEAD_ID }] });
  const res = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
  assert.deepEqual(res.body.clawback, {
    allowed: true, until: '2026-10-31T19:59:59.999Z', refund: 600, paidByAgency: true, owe: 0, netted: 0, fromWallet: 0, refundToDebt: 0,
  });
  assert.equal(pops.invoiceFind[0].status, 'paid');

  // Its own lead on a paid invoice: its reward is netted as usual.
  stubGetOne(t, detailLead({ agent: { _id: AGENCY }, agencyPaymentStatus: 'pending' }), { paidInvoices: [{ leads: [LEAD_ID] }] });
  const own = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, own);
  assert.deepEqual([own.body.clawback.refund, own.body.clawback.netted, own.body.clawback.owe, own.body.clawback.paidByAgency], [200, 400, 0, true]);
});

// ── Decision 2: what the agency owes comes out of its wallet ────────

// Its own lead, commission 700 paid to it, gross 600 received → refund 0, it owes 100.
const ownShortLead = () => leadDoc({ agent: AGENCY, commission: 700 });

test('clawback: agency owes 100, wallet 500 → all of it taken from the wallet, no debt left', async (t) => {
  const seen = stubClawback(t, { found: ownShortLead(), wallet: { bucketBalance: 500 } });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [f, u]), [
    [{ _id: AGENCY, bucketBalance: { $gte: 100 } }, { $inc: { bucketBalance: -100 } }],
  ]);
  assert.deepEqual(seen.wallet, { bucketBalance: 400, clawbackDue: 0 });
  assert.equal(seen.clawback[0].agencyTakenFromWallet, 100);
  assert.equal(seen.clawback[0].agentDebt, 100, 'the record still says what was owed on the lead');
  assert.equal(
    noteTo(seen, AGENCY)[0].body,
    'Claire Aceberos — clawed back, your reward on it was taken from the refund — you owed AED 100; AED 100 was taken from your wallet to cover it',
  );
});

test('clawback: agency owes 100, wallet 30 → 30 taken, 70 stays as its debt', async (t) => {
  const seen = stubClawback(t, { found: ownShortLead(), wallet: { bucketBalance: 30 } });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.wallet, { bucketBalance: 0, clawbackDue: 70 });
  assert.equal(seen.clawback[0].agencyTakenFromWallet, 30);
  assert.equal(
    noteTo(seen, AGENCY)[0].body,
    'Claire Aceberos — clawed back, your reward on it was taken from the refund — AED 30 was taken from your wallet; you owe AED 70; it will be taken from your wallet as money comes in',
  );
});

test('clawback: a wallet below zero covers nothing and never goes lower', async (t) => {
  const seen = stubClawback(t, { found: ownShortLead(), wallet: { bucketBalance: -200 } });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.wallet, { bucketBalance: -200, clawbackDue: 100 });
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u]), [[AGENCY, { $inc: { clawbackDue: 100 } }]]);
  assert.equal(seen.clawback[0].agencyTakenFromWallet, 0);
});

test('clawback: an override paid to this agency on an unpaid lead is taken from its wallet', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending', agencyOverrideAgency: AGENCY, agencyOverrideAmount: 50, agencyOverrideStatus: 'paid' }),
    wallet: { bucketBalance: 80 },
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.wallet, { bucketBalance: 30, clawbackDue: 0 });
  assert.equal(seen.clawback[0].overrideDebt, 50);
  assert.equal(seen.clawback[0].agencyTakenFromWallet, 50);
  assert.equal(noteTo(seen, AGENCY)[0].body, 'Claire Aceberos — taken off your bill — you owed AED 50; AED 50 was taken from your wallet to cover it');
});

test('clawback: the refund first repays what the agency already owed; the rest goes to the wallet', async (t) => {
  const seen = stubClawback(t, { found: leadDoc(), wallet: { bucketBalance: 0, clawbackDue: 250 } });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [f, u]).slice(1), [
    [{ _id: AGENCY, clawbackDue: { $gte: 250 } }, { $inc: { bucketBalance: 350, clawbackDue: -250 } }],
  ], 'the debt and the wallet in one write');
  assert.deepEqual(seen.wallet, { bucketBalance: 350, clawbackDue: 0 });
  assert.equal(seen.clawback[0].grossRefunded, 600);
  assert.equal(seen.clawback[0].agencyRefundToDebt, 250, 'recorded: the part of the refund that repaid old debt');
  assert.equal(seen.creditNote[0].amount, 600, 'the credit note is the whole refund');
  assert.equal(noteTo(seen, AGENCY)[0].body, 'Claire Aceberos — AED 350 added to your wallet, AED 250 used for clawback debt');
});

test('clawback: a refund smaller than the old debt all goes to the debt, the wallet is not touched', async (t) => {
  const seen = stubClawback(t, { found: leadDoc(), wallet: { bucketBalance: 40, clawbackDue: 800 } });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.wallet, { bucketBalance: 40, clawbackDue: 200 });
  assert.equal(seen.userUpdate.filter(([, u]) => u.$inc?.bucketBalance).length, 0, 'the wallet does not move');
  assert.equal(seen.clawback[0].agencyRefundToDebt, 600);
  assert.equal(noteTo(seen, AGENCY)[0].body, 'Claire Aceberos — your AED 600 refund was used for clawback debt');
});

test('getOne (agency): fromWallet = what the wallet would cover now, owe = what would still be owed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const own = detailLead({ agent: { _id: AGENCY }, commission: 700 }); // owes 100 after netting
  const view = async (bucketBalance) => {
    const pops = stubGetOne(t, own, { bucketBalance });
    const res = fakeRes();
    await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
    assert.deepEqual(pops.userReads, [AGENCY]);
    return [res.body.clawback.fromWallet, res.body.clawback.owe];
  };
  assert.deepEqual(await view(500), [100, 0]);
  assert.deepEqual(await view(60), [60, 40]);
  assert.deepEqual(await view(0), [0, 100]);
  assert.deepEqual(await view(-300), [0, 100]);
});

// ── Decision 3: why the agency can't claw back ──────────────────────

test('clawbackInfo reason: only "wait for admin" and "period ended"; never for leads that are not eligible anyway', async (t) => {
  const reasonFor = async (extra, now = NOW) => {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ['Date'], now });
    stubGetOne(t, detailLead(extra));
    const res = fakeRes();
    await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
    return res.body.clawback;
  };
  const waiting = await reasonFor({ agencyPaymentStatus: 'agency_paid' });
  assert.equal(waiting.allowed, false);
  assert.equal(waiting.reason, 'Wait until admin confirms your payment for this lead');
  const ended = await reasonFor({}, new Date('2026-11-15T10:00:00Z'));
  assert.equal(ended.reason, 'The clawback period for this lead has ended');
  for (const extra of [
    { productType: 'loan' },
    { status: 'submitted' },
    { statusHistory: [] },
    { clawedBackAt: new Date('2026-10-10T00:00:00Z'), commissionStatus: 'clawed_back', agencyPaymentStatus: 'refunded' },
  ]) {
    const info = await reasonFor(extra);
    assert.equal(info.allowed, false, JSON.stringify(extra));
    assert.equal('reason' in info, false, JSON.stringify(extra));
  }
  assert.equal('reason' in await reasonFor({}), false, 'allowed: no reason');
});

// ── A paid invoice is also admin's confirmation (agency_paid) ───────

test('clawback: agency_paid lead on a paid invoice → not blocked: claimed without the agency_paid guard, refunded once', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agencyPaymentStatus: 'agency_paid' }), paidInvoices: [{ lead: LEAD_ID }] });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const [filter] = seen.claim[0];
  assert.equal(String(filter._id), LEAD_ID);
  assert.ok('clawedBackAt' in filter);
  assert.equal(filter.clawedBackAt, null);
  assert.equal('agencyPaymentStatus' in filter, false, 'the paid invoice is the confirmation');
  assert.deepEqual(seen.leadUpdate[0][1], { $set: { commissionStatus: 'clawed_back', agencyPaymentStatus: 'refunded', holdAmount: 0 } });
  assert.deepEqual(seen.userUpdate.map(([f, u]) => [String(f._id), u]), [
    [AGENT, { $inc: { clawbackDue: 400 } }],
    [AGENCY, { $inc: { bucketBalance: 600 } }],
  ]);
  assert.equal(seen.clawback[0].grossRefunded, 600);
  assert.equal(seen.clawback[0].agencyPaid, true);
  assert.equal(seen.creditNote.length, 1);
  assert.equal(seen.creditNote[0].amount, 600);
  assert.equal(noteTo(seen, AGENCY)[0].body, 'Claire Aceberos — AED 600 added to your wallet');
});

test('clawback: agency_paid on a paid invoice but the period ended → 400 period ended, nothing claimed', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ agencyPaymentStatus: 'agency_paid', statusHistory: [{ status: 'approved', changedAt: new Date('2026-08-01T06:00:00Z') }] }),
    paidInvoices: [{ lead: LEAD_ID }],
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: 'The clawback period for this lead has ended' });
  assert.equal(seen.claim.length, 0);
  assert.equal(seen.userUpdate.length, 0);
});

test('clawback: agency_paid and NOT on a paid invoice → still waits for admin', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agencyPaymentStatus: 'agency_paid' }), paidInvoices: [{ lead: '5aaaaaaaaaaaaaaaaaaaaaa9' }] });
  const res = await runClawback();
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, WAIT);
  assert.equal(seen.claim.length, 0);
});

test('clawback: on a paid invoice, a missed claim is someone else\'s clawback → 409, no "wait" lookup', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agencyPaymentStatus: 'agency_paid' }), claimed: null, awaiting: { _id: LEAD_ID }, paidInvoices: [{ lead: LEAD_ID }] });
  const res = await runClawback();
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { message: 'This lead was already clawed back' });
  assert.equal(seen.exists.length, 0);
  assert.equal(seen.userUpdate.length, 0);
});

test('getOne (agency): agency_paid on a paid invoice → allowed, no "wait" reason; the period still ends it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  stubGetOne(t, detailLead({ agencyPaymentStatus: 'agency_paid' }), { paidInvoices: [{ lead: LEAD_ID }] });
  const res = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
  assert.deepEqual(res.body.clawback, {
    allowed: true, until: '2026-10-31T19:59:59.999Z', refund: 600, paidByAgency: true, owe: 0, netted: 0, fromWallet: 0, refundToDebt: 0,
  });

  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-15T10:00:00Z') });
  stubGetOne(t, detailLead({ agencyPaymentStatus: 'agency_paid' }), { paidInvoices: [{ leads: [LEAD_ID] }] });
  const ended = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, ended);
  assert.equal(ended.body.clawback.allowed, false);
  assert.equal(ended.body.clawback.reason, 'The clawback period for this lead has ended');
});

// ── A referral agency's debt comes out of its own wallet ────────────

const REFERRAL = '9aaaaaaaaaaaaaaaaaaaaaa9';
const referralLead = (extra = {}) => leadDoc({ agencyOverrideAgency: REFERRAL, agencyOverrideAmount: 100, agencyOverrideStatus: 'paid', ...extra });
const userWrites = (seen, id) => seen.userUpdate.filter(([f]) => String(f._id) === id).map(([f, u]) => [f, u]);

test('clawback: a referral agency owes its override 100, wallet 500 → all of it taken from its wallet, no debt', async (t) => {
  const seen = stubClawback(t, { found: referralLead(), users: { [REFERRAL]: { role: 'agency', bucketBalance: 500 } } });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(userWrites(seen, REFERRAL), [
    [{ _id: REFERRAL, bucketBalance: { $gte: 100 } }, { $inc: { bucketBalance: -100 } }],
  ]);
  assert.deepEqual(seen.users[REFERRAL], { role: 'agency', bucketBalance: 400, clawbackDue: 0 });
  const cb = seen.clawback[0];
  assert.equal(String(cb.overrideRecipient), REFERRAL);
  assert.equal(cb.overrideDebt, 100, 'the record still says what was owed');
  assert.equal(cb.overrideTakenFromWallet, 100);
  assert.equal(cb.agencyTakenFromWallet, 0, 'the clawing agency\'s own take is separate');
  const toReferral = noteTo(seen, REFERRAL);
  assert.equal(toReferral.length, 1);
  assert.equal(toReferral[0].title, 'Reward Clawed Back');
  assert.equal(toReferral[0].body, `Reward of AED 100 for Claire Aceberos was clawed back — you owed AED 100; AED 100 was taken from your wallet to cover it. ${REASON}`);
  assert.equal(toReferral[0].lead, undefined, 'it cannot open another agency\'s lead');
  // The clawing agency is never told the referral agency's money (D17).
  assert.deepEqual(seen.wallet, { bucketBalance: 600, clawbackDue: 0 });
  assert.equal(noteTo(seen, AGENCY)[0].body, 'Claire Aceberos — AED 600 added to your wallet');
  for (const k of ['overrideRecipient', 'overrideDebt', 'overrideTakenFromWallet']) assert.equal(k in res.body.clawback, false, k);
});

test('clawback: a referral agency owes 100, wallet 30 → 30 taken, 70 is its debt; its next wallet credit repays it first', async (t) => {
  const seen = stubClawback(t, { found: referralLead(), users: { [REFERRAL]: { role: 'agency', bucketBalance: 30 } } });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(userWrites(seen, REFERRAL), [
    [{ _id: REFERRAL, bucketBalance: { $gte: 30 } }, { $inc: { bucketBalance: -30 } }],
    [{ _id: REFERRAL }, { $inc: { clawbackDue: 70 } }],
  ]);
  assert.deepEqual(seen.users[REFERRAL], { role: 'agency', bucketBalance: 0, clawbackDue: 70 });
  assert.equal(seen.clawback[0].overrideTakenFromWallet, 30);
  assert.equal(seen.clawback[0].overrideDebt, 100);
  assert.equal(
    noteTo(seen, REFERRAL)[0].body,
    `Reward of AED 100 for Claire Aceberos was clawed back — AED 30 was taken from your wallet; you owe AED 70; it will be taken from your wallet as money comes in. ${REASON}`,
  );
  // Its next wallet credit (top-up, refund, payout overage) repays the 70 first.
  const credit = await creditWallet(REFERRAL, 200);
  assert.deepEqual([credit.repaid, credit.added], [70, 130]);
  assert.deepEqual(seen.users[REFERRAL], { role: 'agency', bucketBalance: 130, clawbackDue: 0 });
});

test('clawback: a referral agency with an empty or negative wallet → nothing taken, never lower, all of it is debt', async (t) => {
  for (const bucketBalance of [0, -50]) {
    const seen = stubClawback(t, { found: referralLead(), users: { [REFERRAL]: { role: 'agency', bucketBalance } } });
    const res = await runClawback();
    assert.equal(res.statusCode, 200);
    assert.deepEqual(userWrites(seen, REFERRAL), [[{ _id: REFERRAL }, { $inc: { clawbackDue: 100 } }]], String(bucketBalance));
    assert.deepEqual(seen.users[REFERRAL], { role: 'agency', bucketBalance, clawbackDue: 100 });
    assert.equal(seen.clawback[0].overrideTakenFromWallet, 0);
    assert.equal(
      noteTo(seen, REFERRAL)[0].body,
      `Reward of AED 100 for Claire Aceberos was clawed back — you owe AED 100; it will be taken from your wallet as money comes in. ${REASON}`,
    );
    t.mock.restoreAll();
    t.mock.timers.reset();
  }
});

test('clawback: a super agent (role agent) keeps the old way: all of it is clawbackDue, its balance untouched, plain note', async (t) => {
  const seen = stubClawback(t, {
    found: leadDoc({ superAgent: SUPER, agencyOverrideAgency: SUPER, agencyOverrideAmount: 100, agencyOverrideStatus: 'paid' }),
    users: { [SUPER]: { role: 'agent', isSuperAgent: true, bucketBalance: 500 } },
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(userWrites(seen, SUPER), [[{ _id: SUPER }, { $inc: { clawbackDue: 100 } }]]);
  assert.equal(seen.users[SUPER].bucketBalance, 500);
  assert.equal(seen.users[SUPER].clawbackDue, 100);
  assert.equal(seen.clawback[0].overrideTakenFromWallet, 0);
  assert.equal(noteTo(seen, SUPER)[0].body, `Reward of AED 100 for Claire Aceberos was clawed back. ${REASON}`);
});

test('clawback: a referral agency whose override was still pending → it loses it, no wallet read or write, plain note', async (t) => {
  const seen = stubClawback(t, {
    found: referralLead({ agencyOverrideStatus: 'pending' }),
    users: { [REFERRAL]: { role: 'agency', bucketBalance: 500 } },
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(seen.userReads.includes(REFERRAL), false);
  assert.deepEqual(userWrites(seen, REFERRAL), []);
  assert.equal(seen.clawback[0].overrideLost, 100);
  assert.equal(seen.clawback[0].overrideTakenFromWallet, 0);
  assert.equal(noteTo(seen, REFERRAL)[0].body, `Reward of AED 100 for Claire Aceberos was clawed back. ${REASON}`);
});

// ── The refund that repays old debt: recorded and previewed ─────────

test('clawback: no old debt → agencyRefundToDebt 0 on the record', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  const res = await runClawback();
  assert.equal(res.statusCode, 200);
  assert.equal(seen.clawback[0].agencyRefundToDebt, 0);
});

test('getOne (agency): refundToDebt = min(refund, what it owes now) so the confirm text can say it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const view = async (lead, clawbackDue) => {
    stubGetOne(t, lead, { clawbackDue });
    const res = fakeRes();
    await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
    return res.body.clawback;
  };
  assert.equal((await view(detailLead(), 250)).refundToDebt, 250);
  assert.equal((await view(detailLead(), 900)).refundToDebt, 600, 'never more than the refund');
  assert.equal((await view(detailLead(), 0)).refundToDebt, 0);
  assert.equal((await view(detailLead(), undefined)).refundToDebt, 0);
  assert.equal((await view(detailLead({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }), 250)).refundToDebt, 0, 'no refund → nothing repaid');
});

test('Owner lead list: rows carry refundToDebt from the agency\'s debt now', async (t) => {
  const row = { ...leadFields({ cardProduct: { _id: CARD, clawbackDays: 30 } }) };
  t.mock.method(Lead, 'find', () => {
    const q = { populate: () => q, sort: async () => [{ ...row, toObject: () => ({ ...row }) }] };
    return q;
  });
  let invoiceFilter;
  t.mock.method(Invoice, 'find', (f) => { invoiceFilter = f; return chainOf([]); });
  t.mock.method(User, 'findById', () => chainOf({ bucketBalance: 0, clawbackDue: 100 }));
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const res = fakeRes();
  await leadCtrl.listForAgency({ user: AGENCY_USER }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body[0].clawback.refundToDebt, 100);
  assert.equal(String(invoiceFilter.agency), AGENCY, 'only this agency\'s paid invoices count');
});

// ── Paid invoices are read again after the claim ────────────────────

// The paid-invoice lookup answers `before` for the read before the claim and `after` for the one after it.
const paidInvoicesBeforeAfter = (t, seen, before, after) => {
  t.mock.method(Invoice, 'find', (f) => {
    if (f.status !== 'paid') { seen.invoiceFind.push(f); return chainOf([]); }
    seen.paidInvoiceFind.push(f);
    return chainOf(seen.paidInvoiceFind.length === 1 ? before : after);
  });
};

test('clawback: the invoice is marked paid between the first read and the claim → the plan uses the fresh read (refunded)', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }) });
  paidInvoicesBeforeAfter(t, seen, [], [{ lead: LEAD_ID }]);
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(seen.paidInvoiceFind.length, 2);
  assert.deepEqual(seen.claim[0][0].agencyPaymentStatus, { $ne: 'agency_paid' }, 'the guard came from the first read');
  assert.equal(seen.leadUpdate[0][1].$set.agencyPaymentStatus, 'refunded');
  assert.equal(seen.clawback[0].grossRefunded, 600);
  assert.equal(seen.clawback[0].agencyPaid, true);
  assert.equal(seen.wallet.bucketBalance, 600);
});

test('clawback: the paid invoice is no longer paid at the claim → the plan treats the lead as unpaid (no refund)', async (t) => {
  const seen = stubClawback(t, { found: leadDoc({ agencyPaymentStatus: 'pending', commissionStatus: 'pending' }) });
  paidInvoicesBeforeAfter(t, seen, [{ lead: LEAD_ID }], []);
  const res = await runClawback();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(seen.leadUpdate[0][1].$set.agencyPaymentStatus, 'cancelled');
  assert.equal(seen.clawback[0].grossRefunded, 0);
  assert.equal(seen.wallet.bucketBalance, 0);
  assert.equal(seen.creditNote.length, 0);
});

test('clawback: the read after the claim fails → the claim is given back, 500, no money moves', async (t) => {
  const seen = stubClawback(t, { found: leadDoc() });
  let calls = 0;
  t.mock.method(Invoice, 'find', () => {
    calls += 1;
    return chainOf(calls === 1 ? [] : Promise.reject(new Error('invoices down')));
  });
  const res = await runClawback();
  assert.equal(res.statusCode, 500);
  assert.equal(seen.claim.length, 1);
  assert.equal(seen.leadUpdate.length, 1, 'only the release');
  const [filter, update, opts] = seen.leadUpdate[0];
  assert.equal(String(filter._id), LEAD_ID);
  assert.deepEqual(filter.clawedBackAt, NOW, 'only our own claim');
  assert.deepEqual(update, { $set: { clawedBackAt: null }, $unset: { clawbackReason: 1, clawedBackBy: 1 } });
  assert.equal(opts.timestamps, false);
  assert.equal(seen.userUpdate.length, 0);
  assert.equal(seen.clawback.length, 0);
  assert.equal(seen.notifications.length, 0);
});

// ---- the lead's extra in a paid monthly slab bonus ----

const SMALL = '111111111111111111111111';
const slabWorld = (t, slabBonus) => {
  const seen = stubClawback(t, { found: leadDoc({ smallAgency: SMALL, superAgent: SMALL, slabBonus }), users: { [AGENT]: { role: 'agent' }, [SMALL]: { role: 'agent' } } });
  const saved = { status: 'approved', clawedBackAt: NOW, smallAgency: SMALL, slabBonus };
  const populated = Lead.findById;
  t.mock.method(Lead, 'findById', (i) => ({ select: () => ({ session: () => ({ lean: async () => saved }) }), populate: () => populated(i).populate() }));
  t.mock.method(Lead, 'updateOne', async (...args) => { seen.leadUpdate.push(args); return { matchedCount: 1 }; });
  t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  const findById = User.findById;
  t.mock.method(User, 'findById', (i) => { const q = findById(i); q.session = () => q; return q; });
  return seen;
};

test('clawback after the monthly bonus was paid: only its own extra is owed, once', async (t) => {
  const seen = slabWorld(t, { payout: CARD, month: '2026-09', extra: 50, amount: 0, takenBack: 0 });
  const res = await runClawback();
  assert.equal(res.statusCode, 200, res.body?.message);
  assert.equal(seen.users[SMALL].clawbackDue, 50);
  assert.deepEqual(seen.leadUpdate.at(-1)[1], { $set: { 'slabBonus.takenBack': 50 } });
  const [note] = noteTo(seen, SMALL);
  assert.equal(note.title, 'Monthly Bonus Clawed Back');
  assert.match(note.body, /AED 50 /);
});

test('clawback of a lead without a paid extra: nothing more is owed', async (t) => {
  for (const slabBonus of [undefined, { payout: CARD, month: '2026-09', extra: 50, takenBack: 50 }]) {
    const seen = slabWorld(t, slabBonus);
    assert.equal((await runClawback()).statusCode, 200);
    assert.equal(seen.users[SMALL].clawbackDue, 0);
    assert.deepEqual(noteTo(seen, SMALL), []);
    t.mock.restoreAll();
    t.mock.timers.reset();
  }
});

test('a failure while taking the extra back does not fail the clawback', async (t) => {
  slabWorld(t, { payout: CARD, month: '2026-09', extra: 50, takenBack: 0 });
  t.mock.method(mongoose.connection, 'transaction', async () => { throw new Error('no DB'); });
  t.mock.method(console, 'error', () => {});
  assert.equal((await runClawback()).statusCode, 200);
});
