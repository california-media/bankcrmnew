import test from 'node:test';
import assert from 'node:assert/strict';
import { clawbackDeductions } from './clawback.js';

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
