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

test('planClawback: pending commission, unpaid agency', () => {
  const p = s.planClawback(
    { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'pending', agencyPaymentStatus: 'pending' },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.userId, 'a1');
  assert.deepEqual([p.agent.lost, p.agent.holdCancelled, p.agent.debt], [400, 0, 0]);
  assert.deepEqual(p.agency, { paymentStatus: 'cancelled', refund: 0 });
});

test('planClawback: payable + received refunds gross', () => {
  const p = s.planClawback(
    { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'payable', agencyPaymentStatus: 'received' },
    { clawingAgencyId: 'ag1' }
  );
  assert.equal(p.agent.lost, 400);
  assert.equal(p.agent.debt, 0);
  assert.deepEqual(p.agency, { paymentStatus: 'refunded', refund: 600 });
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
  assert.deepEqual(p.agency, { paymentStatus: 'refunded', refund: 600 });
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

  const own = s.planClawback({ ...base, agencyOverrideStatus: 'paid', agencyOverrideAgency: 'ag1' }, ctx);
  assert.equal(own.override.debt, 0);
  assert.equal(own.agency.refund, 550);

  const none = s.planClawback({ ...base, agencyOverrideStatus: 'none' }, ctx);
  assert.deepEqual([none.override.userId, none.override.lost, none.override.debt], [null, 0, 0]);
});

// The override already paid to the clawing agency is netted against its refund;
// what the refund cannot cover is debt, never dropped.
test('planClawback: override paid to the clawing agency, nothing to net it against → all of it is debt', () => {
  const ctx = { clawingAgencyId: 'ag1' };
  const own = { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'pending', agencyOverrideStatus: 'paid', agencyOverrideAgency: 'ag1', agencyOverrideAmount: 50 };

  const unpaid = s.planClawback({ ...own, agencyPaymentStatus: 'pending' }, ctx);
  assert.deepEqual(unpaid.agency, { paymentStatus: 'cancelled', refund: 0 });
  assert.equal(unpaid.override.userId, 'ag1');
  assert.deepEqual([unpaid.override.lost, unpaid.override.debt], [0, 50]);

  const bigger = s.planClawback({ ...own, agencyPaymentStatus: 'received', agencyOverrideAmount: 700 }, ctx);
  assert.deepEqual(bigger.agency, { paymentStatus: 'refunded', refund: 0 });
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
});
