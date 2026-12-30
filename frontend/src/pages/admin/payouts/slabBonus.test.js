import test from 'node:test';
import assert from 'node:assert/strict';
import { monthText, slabLines, slabReachedText, nextSlabText, countRuleText, volumeText, filterBonuses, bonusPayment, canSeeSlabBonus } from './slabBonus.js';

const slabs = [{ from: 1, extra: 0 }, { from: 51, extra: 50 }, { from: 101, extra: 100 }];
const loanSlabs = [{ from: 0, extra: 0 }, { from: 1000000, extra: 0.1 }];
const row = (o) => ({
  key: 'k', agency: { _id: 'c1', name: 'Omar Owner', companyName: 'City Finance LLC', email: 'city@t.ae', clawbackDue: 0 },
  month: '2026-11', productType: 'credit_card', status: 'pending', count: 60, loanTotal: 0, countFrom: 'first', slabs,
  reached: slabs[1], next: { ...slabs[2], missing: 41 }, total: 3000, waitingForBank: 0, takenBack: 0, paid: null, ...o,
});

test('month and slabs in words', () => {
  assert.equal(monthText('2026-11'), 'Nov 2026');
  assert.deepEqual(slabLines(row()), ['1 to 50: no extra', '51 to 100: +AED 50 each', '101 and more: +AED 100 each']);
  assert.deepEqual(slabLines(row({ productType: 'loan', slabs: loanSlabs })), ['AED 0 up to AED 1,000,000: no extra', 'AED 1,000,000 and more: +0.1%']);
  assert.deepEqual(slabLines(row({ slabs: [{ from: 1, extra: 25 }] })), ['1 and more: +AED 25 each']);
  // One lead wide: "50 to 50" would read odd.
  assert.deepEqual(slabLines(row({ slabs: [{ from: 1, extra: 5 }, { from: 2, extra: 9 }] })), ['1: +AED 5 each', '2 and more: +AED 9 each']);
  assert.deepEqual(slabLines(row({ slabs: undefined })), []);
});

test('the slab reached and what the next one needs', () => {
  assert.equal(slabReachedText(row()), 'From 51: +AED 50 each');
  assert.equal(slabReachedText(row({ productType: 'loan', slabs: loanSlabs, reached: loanSlabs[1] })), 'From AED 1,000,000: +0.1%');
  assert.equal(slabReachedText(row({ reached: null })), null);
  assert.equal(nextSlabText(row()), '41 more to reach 101');
  assert.equal(nextSlabText(row({ productType: 'loan', next: { from: 1000000, extra: 0.1, missing: 250000 } })), 'AED 250,000 more to reach AED 1,000,000');
  assert.equal(nextSlabText(row({ next: null })), null);
});

test('counting rule and volume', () => {
  assert.equal(countRuleText(row()), 'Every lead of the month gets the extra of the slab reached.');
  assert.equal(countRuleText(row({ countFrom: 'slab' })), "Each slab's extra counts only for the leads inside it.");
  assert.equal(countRuleText(row({ countFrom: 'slab', productType: 'loan' })), "Each slab's % counts only for the part of the loan total inside it.");
  assert.equal(countRuleText(row({ productType: 'loan' })), 'The whole loan total of the month gets the % of the slab reached.');
  assert.equal(volumeText(row()), '60 leads');
  assert.equal(volumeText(row({ count: 1 })), '1 lead');
  assert.equal(volumeText(row({ productType: 'loan', count: 3, loanTotal: 1500000 })), 'AED 1,500,000');
});

test('filters: status, month, agency; rows to pay come first', () => {
  const rows = [
    row({ key: 'run', status: 'running', month: '2026-12' }),
    row({ key: 'paid', status: 'paid', month: '2026-11' }),
    row({ key: 'octPay', month: '2026-10' }),
    row({ key: 'novPay', agency: { _id: 'b1', name: 'Huda Head', companyName: 'Bright Partners' } }),
    row({ key: 'none', status: 'none', month: '2026-09' }),
  ];
  const keys = (f) => filterBonuses(rows, f).map((r) => r.key);
  assert.deepEqual(keys({}), ['novPay', 'octPay', 'run', 'paid', 'none']);
  assert.deepEqual(keys({ status: 'pending' }), ['novPay', 'octPay']);
  assert.deepEqual(keys({ month: '2026-11' }), ['novPay', 'paid']);
  assert.deepEqual(keys({ search: ' bright ' }), ['novPay']);
  assert.deepEqual(keys({ search: 'huda', status: 'pending', month: '2026-10' }), []);
  assert.deepEqual(filterBonuses(undefined, {}), []);
});

test('payment: the debt is taken off first', () => {
  assert.deepEqual(bonusPayment(row()), { deducted: 0, sent: 3000 });
  assert.deepEqual(bonusPayment(row({ agency: { _id: 'c1', clawbackDue: 500 } })), { deducted: 500, sent: 2500 });
  // Bonus below the debt: all of it repays the debt, nothing is sent.
  assert.deepEqual(bonusPayment(row({ agency: { _id: 'c1', clawbackDue: 9000 } })), { deducted: 3000, sent: 0 });
});

test('only the super admin and the finance admin see slab bonuses', () => {
  assert.equal(canSeeSlabBonus({ role: 'admin' }), true);
  assert.equal(canSeeSlabBonus({ role: 'admin', adminScope: 'finance' }), true);
  assert.equal(canSeeSlabBonus({ role: 'admin', adminScope: 'coordinator' }), false);
  assert.equal(canSeeSlabBonus({ role: 'agency' }), false);
  assert.equal(canSeeSlabBonus(null), false);
});
