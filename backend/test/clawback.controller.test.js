const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const Lead = require('../models/Lead');
const User = require('../models/User');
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

// Stubs every model call the clawback endpoint makes and records them.
function stubClawback(t, { found, claimed = found, card = { clawbackDays: 30 }, admins = [ADMIN], lastNote = null } = {}) {
  const seen = { findOne: [], claim: [], leadUpdate: [], userUpdate: [], clawback: [], creditNote: [], notifications: [] };
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  seen.findOneMock = t.mock.method(Lead, 'findOne', async (f) => { seen.findOne.push(f); return found; });
  t.mock.method(CardProduct, 'findById', () => ({ select: async () => card }));
  seen.claimMock = t.mock.method(Lead, 'findOneAndUpdate', async (...args) => { seen.claim.push(args); return claimed; });
  t.mock.method(Lead, 'updateOne', async (...args) => { seen.leadUpdate.push(args); return { acknowledged: true }; });
  t.mock.method(User, 'updateOne', async (...args) => { seen.userUpdate.push(args); return { acknowledged: true }; });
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
  assert.equal(toAgency[0].body, 'Claire Aceberos — AED 600 added to your bucket');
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
    const deleted = t.mock.method(Lead.prototype, 'deleteOne', async () => ({ deletedCount: 1 }));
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

function stubGetOne(t, lead) {
  const pops = [];
  const q = { populate: (...a) => { pops.push(a); return q; }, then: (ok, ko) => Promise.resolve(lead).then(ok, ko) };
  t.mock.method(Lead, 'findOne', () => q);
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
  });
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
  assert.deepEqual(res.body.clawback, { allowed: false, until: '2026-10-31T19:59:59.999Z', refund: 0, paidByAgency: false });
});

test('getOne (agency): a clawed-back lead → allowed false, until null', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  stubGetOne(t, detailLead({ clawedBackAt: new Date('2026-10-10T00:00:00Z'), commissionStatus: 'clawed_back', agencyPaymentStatus: 'refunded' }));
  const res = fakeRes();
  await leadCtrl.getOne({ user: AGENCY_USER, params: { id: LEAD_ID } }, res);
  assert.equal(res.body.clawback.allowed, false);
  assert.equal(res.body.clawback.until, null);
});

test('getOne (agent / admin): no clawback object', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  for (const user of [{ _id: AGENT, role: 'agent' }, ADMIN_USER]) {
    stubGetOne(t, detailLead());
    const res = fakeRes();
    await leadCtrl.getOne({ user, params: { id: LEAD_ID } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal('clawback' in res.body, false, user.role);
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
