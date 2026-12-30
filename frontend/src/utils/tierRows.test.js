import test from 'node:test';
import assert from 'node:assert/strict';
import { withTier, onlyLowestTier } from './tierRows.js';

const rows = [
  { level: 'l1', minimumSalary: 5000, receivable: 850, payable: 60, feeType: 'free' },
  { level: 'l2', minimumSalary: 10000, receivable: 900, payable: 80, feeType: 'paid', annualFeeAmount: 315 },
];

test('an edited tier keeps its fixed level id, whatever changed in it', () => {
  // The popup has no field for the id, so it sends none.
  const next = withTier(rows, 1, { minimumSalary: 12000, receivable: 950, payable: 90, feeType: 'free', annualFeeAmount: null });
  assert.deepEqual(next.map((r) => [r.level, r.minimumSalary, r.payable]), [['l1', 5000, 60], ['l2', 12000, 90]]);
  assert.equal(next[1].annualFeeAmount, null); // a cleared field stays cleared
});

test('a new tier has no id: the server gives one', () => {
  const next = withTier(rows, null, { minimumSalary: 8000, receivable: 870, payable: 70 });
  assert.deepEqual(next.map((r) => [r.level, r.minimumSalary]), [['l1', 5000], [undefined, 8000], ['l2', 10000]]);
});

test('5,000 and 10,000 become 5,000, 8,000 and 12,000 in one save', () => {
  const next = withTier(withTier(rows, 1, { minimumSalary: 12000 }), null, { minimumSalary: 8000 });
  assert.deepEqual(next.map((r) => [r.level, r.minimumSalary]), [['l1', 5000], [undefined, 8000], ['l2', 12000]]);
});

test('tiers that change places keep their own ids', () => {
  const next = withTier(rows, 0, { minimumSalary: 20000 });
  assert.deepEqual(next.map((r) => [r.level, r.minimumSalary]), [['l2', 10000], ['l1', 20000]]);
});

test('the list in the form is not changed itself', () => {
  withTier(rows, 0, { minimumSalary: 1 });
  assert.equal(rows[0].minimumSalary, 5000);
});

test('Fixed keeps the lowest tier with its id', () => {
  assert.deepEqual(onlyLowestTier([rows[1], rows[0]]), [rows[0]]);
  assert.deepEqual(onlyLowestTier([{ level: 'x' }, rows[1]]), [rows[1]]);
  assert.deepEqual(onlyLowestTier([{ level: 'x' }, { level: 'y' }]), [{ level: 'x' }]);
});
