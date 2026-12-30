import test from 'node:test';
import assert from 'node:assert/strict';
import { clawbackDeductions, shareTakenBack, canSettleFromWallet, payoutSums } from './clawback.js';

test('sums net per agent and deducts min(netSum, due)', () => {
  const rows = [
    { agentId: 'A', net: 500, due: 600 },
    { agentId: 'A', net: 500, due: 600 },
    { agentId: 'B', net: 300, due: 0 },
  ];
  assert.deepEqual(clawbackDeductions(rows), { deducted: 600, sent: 700 });
});

test('due larger than net deducts only the net', () => {
  assert.deepEqual(clawbackDeductions([{ agentId: 'A', net: 200, due: 900 }]), { deducted: 200, sent: 0 });
});

test('no rows or missing values give zero', () => {
  assert.deepEqual(clawbackDeductions([]), { deducted: 0, sent: 0 });
  assert.deepEqual(clawbackDeductions([{ agentId: 'A', net: 100 }]), { deducted: 0, sent: 100 });
});

test('SA Differ status tag: paid green, clawed back red, anything else pending gold', async () => {
  const { overrideStatusTag } = await import('./clawback.js');
  assert.equal(typeof overrideStatusTag, 'function');
  assert.deepEqual(overrideStatusTag('paid'), { color: 'green', label: 'Paid' });
  assert.deepEqual(overrideStatusTag('clawed_back'), { color: 'red', label: 'Clawed back' });
  assert.deepEqual(overrideStatusTag('pending'), { color: 'gold', label: 'Pending' });
  assert.deepEqual(overrideStatusTag(undefined), { color: 'gold', label: 'Pending' });
});

test('loan fractions do not leave crumbs', () => {
  assert.deepEqual(clawbackDeductions([{ agentId: 'A', net: 0.1, due: 0 }, { agentId: 'A', net: 0.2, due: 0 }]), { deducted: 0, sent: 0.3 });
});

test('a paid share shows what was taken back; other states and old leads show nothing', () => {
  assert.equal(shareTakenBack({ agencyOverrideStatus: 'paid', agencyOverrideTakenBack: 400 }), 400);
  assert.equal(shareTakenBack({ agencyOverrideStatus: 'paid' }), 0);
  assert.equal(shareTakenBack({ agencyOverrideStatus: 'clawed_back', agencyOverrideTakenBack: 400 }), 0);
  assert.equal(shareTakenBack({ agencyOverrideStatus: 'pending', agencyOverrideTakenBack: 0 }), 0);
});

const waiting = { status: 'disbursed', agencyPaymentStatus: 'pending', commissionStatus: 'pending', commission: 60, agencyOverrideAmount: 0 };

test('full settlement: also a lead with commission 0 and a share, like the server', () => {
  assert.equal(canSettleFromWallet(waiting), true);
  assert.equal(canSettleFromWallet({ ...waiting, commissionStatus: 'none' }), true);
  assert.equal(canSettleFromWallet({ ...waiting, commission: 0, agencyOverrideAmount: 100 }), true);
  assert.equal(canSettleFromWallet({ ...waiting, commission: 0 }), false);
  assert.equal(canSettleFromWallet({ ...waiting, commission: undefined, agencyOverrideAmount: undefined }), false);
  assert.equal(canSettleFromWallet({ ...waiting, status: 'approved' }), false);
  assert.equal(canSettleFromWallet({ ...waiting, agencyPaymentStatus: 'agency_paid' }), false);
  assert.equal(canSettleFromWallet({ ...waiting, commissionStatus: 'paid' }), false);
  assert.equal(canSettleFromWallet({ ...waiting, clawedBackAt: '2026-12-01' }), false);
});

const lead = (o) => ({ productType: 'credit_card', commission: 0, grossCommission: 0, agent: { _id: 'A' }, ...o });

test('pay window: hold per card lead, debt, what is sent', () => {
  const sums = payoutSums([
    lead({ commission: 105, grossCommission: 850, agent: { _id: 'A', clawbackDue: 40 } }),
    lead({ commission: 105, grossCommission: 850, agent: { _id: 'A', clawbackDue: 40 } }),
    lead({ commission: 1000, grossCommission: 2000, productType: 'loan', agent: { _id: 'B', clawbackDue: 5000 } }),
  ], { mode: 'cash', holdPct: 10 });
  // 10.5 is rounded on each lead (11 + 11), as the server does, not on the total (21).
  assert.equal(sums.hold, 22);
  assert.equal(sums.total, 1210);
  assert.equal(sums.net, 1188);
  assert.equal(sums.deducted, 1040);
  assert.equal(sums.sent, 148);
  assert.equal(sums.fromWallet, 0);
  assert.equal(sums.unpaid, 0);
});

test("a small agency's lead takes at most the bank commission from the wallet, MySilah pays the rest", () => {
  const above = lead({ smallAgency: 'c1', commission: 250, grossCommission: 200 });
  assert.deepEqual(['net', 'fromWallet', 'byMySilah', 'sent'].map((k) => payoutSums([above], { mode: 'bucket' })[k]), [250, 200, 50, 250]);
  // With a 10% hold 225 is due now, still above the bank's 200.
  assert.equal(payoutSums([above], { mode: 'bucket', holdPct: 10 }).fromWallet, 200);
  // With 30% it is below: the wallet pays all of it.
  assert.deepEqual([payoutSums([above], { mode: 'bucket', holdPct: 30 }).fromWallet, payoutSums([above], { mode: 'bucket', holdPct: 30 }).byMySilah], [175, 0]);
  // Nobody else is capped.
  assert.equal(payoutSums([{ ...above, smallAgency: null }], { mode: 'bucket' }).fromWallet, 250);
  // One lead below its bank commission does not make room for another one.
  assert.equal(payoutSums([above, lead({ smallAgency: 'c1', commission: 60, grossCommission: 850 })], { mode: 'bucket' }).fromWallet, 260);
  // Paid by MySilah itself: no wallet at all.
  assert.deepEqual([payoutSums([above]).fromWallet, payoutSums([above]).byMySilah], [0, 0]);
});

test('full settlement takes the bank commission; commission 0 sends nothing', () => {
  const zero = lead({ smallAgency: 'c1', commission: 0, grossCommission: 850, agencyOverrideAmount: 100 });
  const sums = payoutSums([zero], { mode: 'bucket-full', holdPct: 10 });
  assert.deepEqual([sums.fromWallet, sums.total, sums.hold, sums.sent, sums.unpaid], [850, 0, 0, 0, 1]);
  assert.equal(payoutSums([zero, lead({ commission: 60, grossCommission: 850 })], { mode: 'bucket-full' }).fromWallet, 1700);
});

test('pay window without leads or with missing fields', () => {
  assert.deepEqual(payoutSums([], { mode: 'bucket' }), { total: 0, hold: 0, net: 0, gross: 0, fromWallet: 0, byMySilah: 0, deducted: 0, sent: 0, unpaid: 0 });
  assert.equal(payoutSums(undefined).sent, 0);
  assert.equal(payoutSums([{ productType: 'loan' }], { mode: 'bucket', holdPct: 10 }).fromWallet, 0);
});

test('isShareDue: a share counts from approval on, not while the lead is still open', async () => {
  const { isShareDue } = await import('./clawback.js');
  assert.equal(isShareDue({ agencyOverrideAmount: 380, agencyOverrideStatus: 'none' }), false);
  assert.equal(isShareDue({ agencyOverrideAmount: 380 }), false);
  assert.equal(isShareDue({ agencyOverrideAmount: 0, agencyOverrideStatus: 'pending' }), false);
  for (const status of ['pending', 'paid', 'clawed_back']) assert.equal(isShareDue({ agencyOverrideAmount: 380, agencyOverrideStatus: status }), true);
});
