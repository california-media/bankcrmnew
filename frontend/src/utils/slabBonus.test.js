import test from 'node:test';
import assert from 'node:assert/strict';
import { bonusNotes, bonusStatus, countingRule, extraText, progressPercent, progressText, slabRows, volumeText } from './slabBonus.js';

const cards = (count, o = {}) => ({
  productType: 'credit_card', count, loanTotal: 0, countFrom: 'first',
  slabs: [{ from: 1, extra: 0 }, { from: 51, extra: 50 }, { from: 101, extra: 100 }], ...o,
});
const loans = (loanTotal, o = {}) => ({
  productType: 'loan', count: 3, loanTotal, countFrom: 'slab', slabs: [{ from: 0, extra: 0 }, { from: 1000000, extra: 0.1 }], ...o,
});

test('what counts this month: leads for cards and accounts, the amount for loans', () => {
  assert.equal(volumeText(cards(44)), '44 cards');
  assert.equal(volumeText(cards(1)), '1 card');
  assert.equal(volumeText({ productType: 'account', count: 0 }), '0 accounts');
  assert.equal(volumeText(loans(1500000)), 'AED 1,500,000');
});

test('the extra of a slab in words', () => {
  assert.equal(extraText(50, 'credit_card'), 'AED 50 extra per card');
  assert.equal(extraText(25, 'account'), 'AED 25 extra per account');
  assert.equal(extraText(0.1, 'loan'), '0.1% extra');
  assert.equal(extraText(0, 'loan'), 'No extra');
});

test('how much more to the next slab', () => {
  assert.equal(progressText(cards(44, { next: { from: 51, extra: 50, missing: 7 } })), '7 more cards to reach AED 50 extra per card');
  assert.equal(progressText(cards(50, { next: { from: 51, extra: 50, missing: 1 } })), '1 more card to reach AED 50 extra per card');
  assert.equal(progressText(loans(400000, { next: { from: 1000000, extra: 0.1, missing: 600000 } })), 'AED 600,000 more in loans to reach 0.1% extra');
  assert.equal(progressText(cards(120, { next: null })), 'You reached the highest slab');
});

test('the bar is full only when no slab is left', () => {
  assert.equal(progressPercent(cards(0, { next: { from: 51, extra: 50, missing: 51 } })), 0);
  assert.equal(progressPercent(cards(44, { next: { from: 51, extra: 50, missing: 7 } })), 86);
  assert.equal(progressPercent(loans(999999, { next: { from: 1000000, extra: 0.1, missing: 1 } })), 99);
  assert.equal(progressPercent(cards(120, { next: null })), 100);
});

test('the slab table: a slab ends where the next one starts', () => {
  const rows = slabRows(cards(60, { reached: { from: 51, extra: 50 } }));
  assert.deepEqual(rows.map((r) => r.range), ['1 to 50', '51 to 100', '101 and more']);
  assert.deepEqual(rows.map((r) => r.reached), [false, true, false]);
  assert.deepEqual(rows.map((r) => r.extra), ['No extra', 'AED 50 per card', 'AED 100 per card']);
  assert.deepEqual(slabRows(cards(0, { slabs: [{ from: 1, extra: 5 }, { from: 2, extra: 6 }] })).map((r) => r.range), ['1', '2 and more']);
  assert.deepEqual(slabRows(loans(0, { slabs: [{ from: 0, extra: 0 }, { from: 1000000, extra: 0.1 }, { from: 2000000, extra: 0.25 }] })).map((r) => [r.range, r.extra]), [
    ['Below AED 1,000,000', 'No extra'], ['From AED 1,000,000', '0.1%'], ['From AED 2,000,000', '0.25%'],
  ]);
  assert.deepEqual(slabRows(loans(0, { slabs: [{ from: 0, extra: 0.1 }] })).map((r) => r.range), ['Any amount']);
});

test('the counting rule in words', () => {
  assert.equal(countingRule('first', 'credit_card'), 'Every card of the month gets the extra of the slab you reach.');
  assert.equal(countingRule('slab', 'account'), 'Each account gets the extra of the slab its own number is in.');
  assert.equal(countingRule('first', 'loan'), 'The whole loan total gets the extra of the slab you reach.');
  assert.equal(countingRule('slab', 'loan'), 'Each part of the loan total gets the extra of the slab it is in.');
});

test('an earlier month: status, debt taken off and what was taken back', () => {
  assert.deepEqual(bonusStatus({ status: 'pending' }), { color: 'gold', label: 'Pending' });
  assert.deepEqual(bonusStatus({ status: 'paid' }), { color: 'green', label: 'Paid' });
  assert.deepEqual(bonusStatus({ status: 'none' }), { color: 'default', label: 'No bonus' });
  assert.deepEqual(bonusNotes({ paid: { clawbackDeducted: 400, amountSent: 2100 }, takenBack: 50 }), ['AED 400 debt taken off', 'AED 50 taken back']);
  assert.deepEqual(bonusNotes({ paid: { clawbackDeducted: 0, amountSent: 2500 }, takenBack: 0 }), []);
  assert.deepEqual(bonusNotes({ paid: null }), []);
});
