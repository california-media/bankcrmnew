import test from 'node:test';
import assert from 'node:assert/strict';
import { getCardActions } from './cardActions.js';

const lead = (extra) => ({ status: 'approved', bank: { hasCpv: true, hasActivation: true, hasSpend: false }, ...extra });
const steps = (l) => { const a = getCardActions(l); return [a.cpv, a.activate, a.spend, a.canDisburse]; };

test('a bank with CPV and Activation: both first, then Mark Disbursed', () => {
  assert.deepEqual(steps(lead()), [true, true, false, false]);
  assert.deepEqual(steps(lead({ cpvDone: true })), [false, true, false, false]);
  assert.deepEqual(steps(lead({ cpvDone: true, activateDone: true })), [false, false, false, true]);
});

test('a bank without CPV and Activation can be disbursed at once', () => {
  assert.deepEqual(steps(lead({ bank: { hasCpv: false, hasActivation: false } })), [false, false, false, true]);
});

test('a bank with Spend shows it until it is done', () => {
  const bank = { hasSpend: true };
  assert.deepEqual(steps(lead({ bank, cpvDone: true, activateDone: true })), [false, false, true, true]);
  assert.deepEqual(steps(lead({ bank, cpvDone: true, activateDone: true, spendDone: true })), [false, false, false, true]);
});

test('nothing before approval or after it is disbursed', () => {
  for (const status of ['submitted', 'disbursed', 'rejected']) assert.deepEqual(steps(lead({ status, cpvDone: true, activateDone: true })), [false, false, false, false]);
  assert.deepEqual(steps(null), [false, false, false, false]);
});
