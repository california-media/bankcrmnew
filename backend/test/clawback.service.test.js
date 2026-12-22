const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('../services/clawback.service');
const Lead = require('../models/Lead');
const User = require('../models/User');
const Clawback = require('../models/Clawback');

const card = { productType: 'credit_card', status: 'approved' };
const approvedAt = (iso) => ({ status: 'approved', changedAt: new Date(iso) });

test('clawbackPeriodDays: days, months x 30, default 90', () => {
  assert.equal(s.clawbackPeriodDays({ clawbackDays: 45 }), 45);
  assert.equal(s.clawbackPeriodDays({ clawbackDays: 0, clawbackMonths: 3 }), 90);
  assert.equal(s.clawbackPeriodDays({}), 90);
  assert.equal(s.clawbackPeriodDays(null), 90);
});

test('latestApprovalAt: latest approved entry, null when none', () => {
  const lead = {
    statusHistory: [
      approvedAt('2026-09-01T06:00:00Z'),
      { status: 'under_review', changedAt: new Date('2026-09-05T06:00:00Z') },
      approvedAt('2026-10-01T06:00:00Z'),
    ],
  };
  assert.equal(s.latestApprovalAt(lead).toISOString(), '2026-10-01T06:00:00.000Z');
  assert.equal(s.latestApprovalAt({ statusHistory: [{ status: 'submitted', changedAt: new Date() }] }), null);
  assert.equal(s.latestApprovalAt({}), null);
});

test('latestApprovalAt: an approval put back by Undo Rejection does not restart the period', () => {
  const lead = {
    statusHistory: [
      approvedAt('2026-10-01T06:00:00Z'),
      { status: 'rejected', changedAt: new Date('2026-12-20T06:00:00Z') },
      { ...approvedAt('2026-12-22T06:00:00Z'), restored: true },
    ],
  };
  assert.equal(s.latestApprovalAt(lead).toISOString(), '2026-10-01T06:00:00.000Z');
});

test('clawbackWindow: last allowed day is approval Dubai day + period, compared in Dubai days', () => {
  const lead = { ...card, statusHistory: [approvedAt('2026-10-01T06:00:00Z')] };
  const inside = s.clawbackWindow(lead, { clawbackDays: 30 }, new Date('2026-10-31T19:30:00Z'));
  assert.equal(inside.allowed, true);
  assert.equal(inside.reason, null);
  assert.equal(inside.until.toISOString(), '2026-10-31T19:59:59.999Z');
  const outside = s.clawbackWindow(lead, { clawbackDays: 30 }, new Date('2026-10-31T20:30:00Z'));
  assert.equal(outside.allowed, false);
  assert.equal(outside.reason, 'The clawback period for this lead has ended');
});

test('clawbackWindow: refusals', () => {
  const now = new Date('2026-10-05T06:00:00Z');
  const hist = [approvedAt('2026-10-01T06:00:00Z')];
  const r = (lead) => s.clawbackWindow(lead, { clawbackDays: 30 }, now);
  assert.equal(r({ productType: 'loan', status: 'approved', statusHistory: hist }).reason, 'Only credit card leads can be clawed back');
  assert.equal(r({ ...card, status: 'submitted', statusHistory: hist }).reason, 'Only approved leads can be clawed back');
  assert.equal(r({ ...card, clawedBackAt: new Date(), statusHistory: hist }).reason, 'This lead was already clawed back');
  assert.equal(r({ ...card, statusHistory: [] }).reason, 'This lead has no approval date');
  assert.equal(r({ ...card, status: 'disbursed', statusHistory: hist }).allowed, true);
  assert.equal(r({ productType: 'loan', statusHistory: hist }).until, null);
});

test('clawbackWindow: agency paid but not confirmed by admin → refused, the window end still given', () => {
  const lead = { ...card, agencyPaymentStatus: 'agency_paid', statusHistory: [approvedAt('2026-10-01T06:00:00Z')] };
  const w = s.clawbackWindow(lead, { clawbackDays: 30 }, new Date('2026-10-05T06:00:00Z'));
  assert.equal(w.allowed, false);
  assert.equal(w.reason, 'Wait until admin confirms your payment for this lead');
  assert.equal(w.reason, s.AWAITING_CONFIRMATION_MESSAGE);
  assert.equal(w.until.toISOString(), '2026-10-31T19:59:59.999Z');
  // Period over wins; pending / received / unset are not blocked by it.
  assert.equal(s.clawbackWindow(lead, { clawbackDays: 30 }, new Date('2026-11-05T06:00:00Z')).reason, 'The clawback period for this lead has ended');
  for (const agencyPaymentStatus of ['pending', 'received', undefined]) {
    assert.equal(s.clawbackWindow({ ...lead, agencyPaymentStatus }, { clawbackDays: 30 }, new Date('2026-10-05T06:00:00Z')).allowed, true, String(agencyPaymentStatus));
  }
});

test('clawbackWindow: agency_paid on a paid invoice → allowed (admin marking the invoice paid is the confirmation); the period still ends it', () => {
  const lead = { ...card, agencyPaymentStatus: 'agency_paid', statusHistory: [approvedAt('2026-10-01T06:00:00Z')] };
  const open = s.clawbackWindow(lead, { clawbackDays: 30 }, new Date('2026-10-05T06:00:00Z'), { invoicePaid: true });
  assert.deepEqual([open.allowed, open.reason, open.until.toISOString()], [true, null, '2026-10-31T19:59:59.999Z']);
  const ended = s.clawbackWindow(lead, { clawbackDays: 30 }, new Date('2026-11-05T06:00:00Z'), { invoicePaid: true });
  assert.deepEqual([ended.allowed, ended.reason], [false, s.PERIOD_ENDED_MESSAGE]);
  const notInvoiced = s.clawbackWindow(lead, { clawbackDays: 30 }, new Date('2026-10-05T06:00:00Z'), { invoicePaid: false });
  assert.equal(notInvoiced.reason, s.AWAITING_CONFIRMATION_MESSAGE);
  // Other refusals stay whatever the invoice says.
  assert.equal(s.clawbackWindow({ ...lead, clawedBackAt: new Date() }, { clawbackDays: 30 }, new Date('2026-10-05T06:00:00Z'), { invoicePaid: true }).reason, 'This lead was already clawed back');
});

// The agency's own lead (agent === clawing agency): what it was paid as the
// agent is netted against its refund; what the refund cannot cover is debt.
test('planClawback: agency\'s own lead, paid → its reward comes off the refund, nothing owed', () => {
  const p = s.planClawback(
    { agent: 'ag1', commission: 400, grossCommission: 600, commissionStatus: 'paid', agencyPaymentStatus: 'received' },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.userId, 'ag1');
  assert.deepEqual([p.agent.lost, p.agent.holdCancelled, p.agent.debt], [0, 0, 0]);
  assert.deepEqual(p.agency, { paymentStatus: 'refunded', refund: 200, netted: 400, owes: 0 });
});

test('planClawback: agency\'s own lead, reward bigger than the refund → the rest stays as debt', () => {
  const p = s.planClawback(
    { agent: { _id: 'ag1' }, commission: 700, grossCommission: 600, commissionStatus: 'paid', agencyPaymentStatus: 'received' },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.debt, 100);
  assert.deepEqual(p.agency, { paymentStatus: 'refunded', refund: 0, netted: 600, owes: 100 });
});

test('planClawback: agency\'s own lead with an unreleased hold → only what it received is netted', () => {
  const p = s.planClawback(
    { agent: 'ag1', commission: 400, grossCommission: 600, commissionStatus: 'paid', holdAmount: 100, holdReleased: false, agencyPaymentStatus: 'received' },
    { clawingAgencyId: 'ag1' }
  );
  assert.deepEqual([p.agent.holdCancelled, p.agent.debt], [100, 0]);
  assert.equal(p.agency.refund, 300);
  assert.equal(p.agency.netted, 300);
  assert.equal(p.agency.owes, 0);
});

test('planClawback: agency\'s own lead, agency never paid → nothing to net, the whole reward is debt', () => {
  const p = s.planClawback(
    { agent: 'ag1', commission: 400, grossCommission: 600, commissionStatus: 'paid', agencyPaymentStatus: 'pending' },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.debt, 400);
  assert.deepEqual(p.agency, { paymentStatus: 'cancelled', refund: 0, netted: 0, owes: 400 });
});

test('planClawback: agency\'s own lead, reward not paid yet → lost, full refund', () => {
  const p = s.planClawback(
    { agent: 'ag1', commission: 400, grossCommission: 600, commissionStatus: 'payable', agencyPaymentStatus: 'received' },
    { clawingAgencyId: 'ag1' }
  );
  assert.deepEqual([p.agent.lost, p.agent.debt], [400, 0]);
  assert.equal(p.agency.refund, 600);
  assert.deepEqual([p.agency.netted, p.agency.owes], [0, 0]);
});

test('planClawback: override to the clawing agency is netted first, its own reward from what is left', () => {
  const p = s.planClawback(
    {
      agent: 'ag1', commission: 400, grossCommission: 600, commissionStatus: 'paid', agencyPaymentStatus: 'received',
      agencyOverrideAgency: 'ag1', agencyOverrideAmount: 300, agencyOverrideStatus: 'paid',
    },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.override.debt, 0);
  assert.equal(p.agent.debt, 100);
  assert.equal(p.agency.refund, 0);
  // 300 override + 300 of its own reward kept from the 600 refund; 100 of the reward still owed
  assert.equal(p.agency.netted, 600);
  assert.equal(p.agency.owes, 100);
});

test('planClawback: another agent\'s lead is not netted (agent owes, agency gets the gross)', () => {
  const p = s.planClawback(
    { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'paid', agencyPaymentStatus: 'received' },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.debt, 400);
  assert.equal(p.agency.refund, 600);
  // The agent's debt is the agent's money, never the agency's (D17).
  assert.deepEqual([p.agency.netted, p.agency.owes], [0, 0]);
});

test('planClawback: pending commission, unpaid agency', () => {
  const p = s.planClawback(
    { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'pending', agencyPaymentStatus: 'pending' },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.userId, 'a1');
  assert.deepEqual([p.agent.lost, p.agent.holdCancelled, p.agent.debt], [400, 0, 0]);
  assert.deepEqual(p.agency, { paymentStatus: 'cancelled', refund: 0, netted: 0, owes: 0 });
});

test('planClawback: payable + received refunds gross', () => {
  const p = s.planClawback(
    { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'payable', agencyPaymentStatus: 'received' },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.lost, 400);
  assert.equal(p.agent.debt, 0);
  assert.deepEqual(p.agency, { paymentStatus: 'refunded', refund: 600, netted: 0, owes: 0 });
});

test('planClawback: paid with hold not released cancels the hold', () => {
  const p = s.planClawback(
    { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'paid', holdAmount: 100, holdReleased: false },
    { clawingAgencyId: 'ag1' }
  );
  assert.deepEqual([p.agent.lost, p.agent.holdCancelled, p.agent.debt], [0, 100, 300]);
});

test('planClawback: paid with hold released is all debt', () => {
  const p = s.planClawback(
    { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'paid', holdAmount: 100, holdReleased: true },
    { clawingAgencyId: 'ag1' }
  );
  assert.deepEqual([p.agent.lost, p.agent.holdCancelled, p.agent.debt], [0, 0, 400]);
});

test('planClawback: agency_paid refunds gross', () => {
  const p = s.planClawback(
    { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'paid', agencyPaymentStatus: 'agency_paid' },
    { clawingAgencyId: 'ag1' }
  );
  assert.deepEqual(p.agency, { paymentStatus: 'refunded', refund: 600, netted: 0, owes: 0 });
});

test('planClawback: override pending, paid elsewhere, paid to the clawing agency', () => {
  const base = { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'paid', agencyPaymentStatus: 'received', agencyOverrideAmount: 50 };
  const ctx = { clawingAgencyId: 'ag1' };

  const pending = s.planClawback({ ...base, agencyOverrideStatus: 'pending', agencyOverrideAgency: 'sa1' }, ctx);
  assert.equal(pending.override.userId, 'sa1');
  assert.deepEqual([pending.override.lost, pending.override.debt], [50, 0]);

  const other = s.planClawback({ ...base, agencyOverrideStatus: 'paid', agencyOverrideAgency: { _id: 'sa1' } }, ctx);
  assert.equal(other.override.userId, 'sa1');
  assert.deepEqual([other.override.lost, other.override.debt], [0, 50]);
  assert.equal(other.agency.refund, 600);
  assert.deepEqual([other.agency.netted, other.agency.owes], [0, 0], 'another recipient\'s debt is not the agency\'s');

  const own = s.planClawback({ ...base, agencyOverrideStatus: 'paid', agencyOverrideAgency: 'ag1' }, ctx);
  assert.equal(own.override.debt, 0);
  assert.equal(own.agency.refund, 550);
  assert.deepEqual([own.agency.netted, own.agency.owes], [50, 0]);

  const none = s.planClawback({ ...base, agencyOverrideStatus: 'none' }, ctx);
  assert.deepEqual([none.override.userId, none.override.lost, none.override.debt], [null, 0, 0]);
});

// The override already paid to the clawing agency is netted against its refund;
// what the refund cannot cover is debt, never dropped.
test('planClawback: override paid to the clawing agency, nothing to net it against → all of it is debt', () => {
  const ctx = { clawingAgencyId: 'ag1' };
  const own = { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'pending', agencyOverrideStatus: 'paid', agencyOverrideAgency: 'ag1', agencyOverrideAmount: 50 };

  const unpaid = s.planClawback({ ...own, agencyPaymentStatus: 'pending' }, ctx);
  assert.deepEqual(unpaid.agency, { paymentStatus: 'cancelled', refund: 0, netted: 0, owes: 50 });
  assert.equal(unpaid.override.userId, 'ag1');
  assert.deepEqual([unpaid.override.lost, unpaid.override.debt], [0, 50]);

  const bigger = s.planClawback({ ...own, agencyPaymentStatus: 'received', agencyOverrideAmount: 700 }, ctx);
  assert.deepEqual(bigger.agency, { paymentStatus: 'refunded', refund: 0, netted: 600, owes: 100 });
  assert.deepEqual([bigger.override.lost, bigger.override.debt], [0, 100]);
});

test('planClawback: lead with no agent', () => {
  const p = s.planClawback(
    { agent: null, commission: 400, grossCommission: 600, commissionStatus: 'paid', holdAmount: 100 },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.userId, null);
  assert.deepEqual([p.agent.lost, p.agent.holdCancelled, p.agent.debt], [0, 0, 0]);
});

test('splitPayout covers the debt first and never goes negative', () => {
  assert.deepEqual(s.splitPayout(500, 400), { deducted: 400, sent: 100 });
  assert.deepEqual(s.splitPayout(300, 400), { deducted: 300, sent: 0 });
  assert.deepEqual(s.splitPayout(500, 0), { deducted: 0, sent: 500 });
  assert.deepEqual(s.splitPayout(500, -5), { deducted: 0, sent: 500 });
});

test('clawed back helpers', () => {
  assert.equal(s.CLAWED_BACK_MESSAGE, 'This lead was clawed back');
  assert.equal(s.isClawedBack({ clawedBackAt: new Date() }), true);
  assert.equal(s.isClawedBack({}), false);
});

test('models accept the clawback values and defaults', () => {
  const lead = new Lead({ commissionStatus: 'clawed_back', agencyPaymentStatus: 'refunded', agencyOverrideStatus: 'clawed_back' });
  const err = lead.validateSync();
  for (const path of ['commissionStatus', 'agencyPaymentStatus', 'agencyOverrideStatus']) {
    assert.equal(err?.errors?.[path], undefined, path);
  }
  assert.equal(new Lead({ agencyPaymentStatus: 'cancelled' }).validateSync()?.errors?.agencyPaymentStatus, undefined);
  assert.equal(new Lead({}).holdClawbackDeducted, 0);
  assert.equal(new Lead({}).agencyOverrideClawbackDeducted, 0);
  assert.equal(new Lead({ payoutHistory: [{ amount: 1 }] }).payoutHistory[0].clawbackDeducted, 0);
  assert.equal(new User({}).clawbackDue, 0);
  assert.ok(new User({ clawbackDue: -1 }).validateSync().errors.clawbackDue);
  assert.ok(new Clawback({}).validateSync().errors.lead);
  assert.equal(new Clawback({}).agencyPaid, false);
  assert.equal(new Clawback({}).agencyNetted, 0);
  assert.equal(new Clawback({}).overrideTakenFromWallet, 0);
});
