import test from 'node:test';
import assert from 'node:assert/strict';
import { isPaidLead, paidDateOf, leadProfit, lessBonuses, profitTotals, profitBy, paidSlabBonuses } from './leadProfit.js';

const paid = { commissionStatus: 'paid', commission: 60, grossCommission: 850, commissionPaidAt: '2026-11-05' };
const withShare = { ...paid, agencyOverrideAmount: 40, agencyOverrideStatus: 'pending' };
const zero = { commissionStatus: 'pending', commission: 0, grossCommission: 850, agencyOverrideAmount: 100, agencyOverrideStatus: 'paid', agencyOverridePaidAt: '2026-12-03' };

test('a normal lead: bank commission less the agent', () => {
  assert.equal(isPaidLead(paid), true);
  assert.deepEqual(leadProfit(paid), { received: 850, paid: 60, share: 0, profit: 790 });
});

test('the share counts as soon as it is due, paid or not', () => {
  assert.deepEqual(leadProfit(withShare), { received: 850, paid: 60, share: 40, profit: 750 });
  assert.equal(leadProfit({ ...withShare, agencyOverrideStatus: 'paid' }).profit, 750);
  // Taken back in full, or never due.
  assert.equal(leadProfit({ ...withShare, agencyOverrideStatus: 'clawed_back', agencyOverrideTakenBack: 40 }).profit, 790);
  assert.equal(leadProfit({ ...withShare, agencyOverrideStatus: 'none' }).profit, 790);
});

test('what was taken back in part is no cost any more', () => {
  const loan = { ...paid, grossCommission: 6000, commission: 2500, commissionTakenBack: 500, agencyOverrideAmount: 3500, agencyOverrideStatus: 'paid', agencyOverrideTakenBack: 700 };
  assert.deepEqual(leadProfit(loan), { received: 6000, paid: 2000, share: 2800, profit: 1200 });
});

test('a hold that is not released is still owed to the agent', () => {
  assert.equal(leadProfit({ ...paid, commission: 1000, grossCommission: 2000, holdAmount: 100, holdReleased: false }).paid, 1000);
});

test('an agency amount above the bank commission is a loss', () => {
  assert.equal(leadProfit({ ...paid, grossCommission: 200, commission: 150, agencyOverrideAmount: 100, agencyOverrideStatus: 'pending' }).profit, -50);
});

test('commission 0: a row from the day its share is paid', () => {
  assert.equal(isPaidLead(zero), true);
  assert.equal(paidDateOf(zero), '2026-12-03');
  assert.deepEqual(leadProfit(zero), { received: 850, paid: 0, share: 100, profit: 750 });
  assert.equal(isPaidLead({ ...zero, agencyOverrideStatus: 'pending', agencyOverridePaidAt: undefined }), false);
  // Settled from the wallet: "paid" with AED 0, the share follows later.
  const settled = { ...zero, commissionStatus: 'paid', commissionPaidAt: '2026-11-28', agencyOverrideStatus: 'pending', agencyOverridePaidAt: undefined };
  assert.equal(isPaidLead(settled), false);
  assert.equal(paidDateOf({ ...settled, agencyOverrideStatus: 'paid', agencyOverridePaidAt: '2026-12-03' }), '2026-12-03');
});

test('a share paid before the agent does not make a row yet', () => {
  assert.equal(isPaidLead({ ...withShare, commissionStatus: 'payable', agencyOverrideStatus: 'paid' }), false);
  assert.equal(paidDateOf(withShare), '2026-11-05');
});

test('rejected, clawed back and unpaid leads are no rows', () => {
  assert.equal(isPaidLead({ ...withShare, commissionStatus: 'clawed_back', agencyOverrideStatus: 'clawed_back' }), false);
  assert.equal(isPaidLead({ ...zero, agencyOverrideStatus: 'clawed_back' }), false);
  // A clawback that stopped halfway: the date is set, the statuses are not.
  assert.equal(isPaidLead({ ...paid, clawedBackAt: '2026-12-01' }), false);
  assert.equal(isPaidLead({ commissionStatus: 'payable', commission: 60 }), false);
});

test('old leads without the new fields', () => {
  const old = { commissionStatus: 'paid', commission: 60, grossCommission: 850 };
  assert.equal(isPaidLead(old), true);
  assert.equal(paidDateOf(old), null);
  assert.equal(leadProfit(old).profit, 790);
  assert.deepEqual(leadProfit({ commissionStatus: 'paid' }), { received: 0, paid: 0, share: 0, profit: 0 });
  assert.equal(isPaidLead({ commissionStatus: 'paid' }), true); // as before: paid with nothing in it
  assert.equal(isPaidLead({}), false);
});

test('totals add up without crumbs', () => {
  const rows = [0.1, 0.2, 0.7].map((commission) => leadProfit({ commissionStatus: 'paid', commission, grossCommission: 1 }));
  assert.deepEqual(profitTotals(rows), { received: 3, paid: 1, share: 0, profit: 2 });
  assert.deepEqual(profitTotals([]), { received: 0, paid: 0, share: 0, profit: 0 });
});

test('profit per name, highest first, a loss last', () => {
  const rows = [{ bank: 'ADCB', profit: 10 }, { bank: 'HSBC', profit: 50 }, { bank: 'ADCB', profit: 5 }, { profit: 99 }, { bank: 'ENBD', profit: -3 }];
  assert.deepEqual(profitBy(rows, (r) => r.bank), [{ name: 'HSBC', profit: 50 }, { name: 'ADCB', profit: 15 }, { name: 'ENBD', profit: -3 }]);
});

test('slab bonuses: only paid ones, by the day of the payment, less what was taken back', () => {
  const rows = [
    { status: 'paid', total: 2550, takenBack: 50, paid: { paidAt: '2026-12-02' } },
    { status: 'paid', total: 900, takenBack: 0, paid: { paidAt: '2026-11-02' } },
    { status: 'pending', total: 700, paid: null },
    { status: 'running', total: 300 },
  ];
  assert.deepEqual([paidSlabBonuses(rows).count, paidSlabBonuses(rows).total], [2, 3400]);
  const december = paidSlabBonuses(rows, (d) => d.startsWith('2026-12'));
  assert.deepEqual([december.count, december.total], [1, 2500]);
  assert.deepEqual(paidSlabBonuses(undefined), { items: [], count: 0, total: 0 });
  assert.equal(lessBonuses(3000.3, 2500.1), 500.2);
  assert.equal(lessBonuses(100, 2500), -2400);
});
