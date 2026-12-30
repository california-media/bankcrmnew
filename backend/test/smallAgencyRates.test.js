const test = require('node:test');
const assert = require('node:assert/strict');
const { levelsFor } = require('../services/smallAgency.service');

// From a product and a small agency's own amounts to what is paid per salary level.

const CARD = { commissionBrackets: [
  { level: 'B', minimumSalary: 10000, receivable: 700, payable: 400, agencyOverride: 100 },
  { level: 'A', minimumSalary: 5000, receivable: 850, payable: 60, agencyOverride: 40 },
] };
const LOAN = { commissionBrackets: [{ level: 'L', minimumSalary: 0, receivable: 1, payable: 0.6, agencyOverridePct: 0.2, agencyOverride: 999 }] };
const rate = (...brackets) => ({ brackets });
const pick = (levels, ...keys) => levels.map((l) => keys.map((k) => l[k]));

test('no amounts set: what a super agent earns on its own lead, and the normal agent amount', () => {
  const levels = levelsFor(CARD, 'credit_card', null);
  assert.deepEqual(pick(levels, 'minimumSalary', 'total', 'agentAmount', 'isDefault'), [[5000, 100, 60, true], [10000, 500, 400, true]]);
  assert.deepEqual(pick(levels, 'bankPays', 'normalAgent', 'defaultTotal', 'ownTotal', 'ownAgentAmount'), [[850, 60, 100, null, null], [700, 400, 500, null, null]]);
});

test('loans: the default is a percentage, without rounding noise and without the old flat amount', () => {
  assert.deepEqual(pick(levelsFor(LOAN, 'loan', null), 'total', 'agentAmount'), [[0.8, 0.6]]);
});

test('own amounts are used for their level only', () => {
  const levels = levelsFor(CARD, 'credit_card', rate({ level: 'A', total: 600, agentAmount: 450 }));
  assert.deepEqual(pick(levels, 'total', 'agentAmount', 'isDefault', 'checkAmount'), [[600, 450, false, false], [500, 400, true, false]]);
});

test('one amount set, the other empty: the empty one is the default', () => {
  assert.deepEqual(pick(levelsFor(CARD, 'credit_card', rate({ level: 'A', total: 600, agentAmount: null })), 'total', 'agentAmount')[0], [600, 60]);
  assert.deepEqual(pick(levelsFor(CARD, 'credit_card', rate({ level: 'A', total: null, agentAmount: 80 })), 'total', 'agentAmount')[0], [100, 80]);
});

test('0 is a real 0, not the default', () => {
  assert.deepEqual(pick(levelsFor(CARD, 'credit_card', rate({ level: 'A', total: 600, agentAmount: 0 })), 'total', 'agentAmount')[0], [600, 0]);
  assert.deepEqual(pick(levelsFor(CARD, 'credit_card', rate({ level: 'A', total: 0 })), 'total', 'agentAmount')[0], [0, 0]);
});

test('an agency amount below the agent amount: the agents get no more than the agency', () => {
  assert.deepEqual(pick(levelsFor(CARD, 'credit_card', rate({ level: 'A', total: 50 })), 'total', 'agentAmount', 'agentCut')[0], [50, 50, true]);
  assert.equal(levelsFor(CARD, 'credit_card', null)[0].agentCut, false);
});

test('above what the bank pays is marked', () => {
  assert.equal(levelsFor(CARD, 'credit_card', rate({ level: 'A', total: 851 }))[0].aboveBank, true);
  assert.equal(levelsFor(CARD, 'credit_card', rate({ level: 'A', total: 850 }))[0].aboveBank, false);
});

test('an amount whose level is gone: the levels without an amount say "check amount"', () => {
  const levels = levelsFor(CARD, 'credit_card', rate({ level: 'A', total: 600 }, { level: 'GONE', total: 700 }));
  assert.deepEqual(pick(levels, 'checkAmount'), [[false], [true]]);
});

test('a product without levels, or no product, has none', () => {
  assert.deepEqual(levelsFor({ commissionBrackets: [] }, 'loan', null), []);
  assert.deepEqual(levelsFor(null, 'loan', null), []);
});
