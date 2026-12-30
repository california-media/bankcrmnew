import test from 'node:test';
import assert from 'node:assert/strict';
import { agentAmountState, agentLeadShare, loanRewardAmount, ownLeadReward } from './reward.js';

test('loan reward in AED = loan amount x rate', () => {
  assert.equal(loanRewardAmount({ payable: 1 }, 100000, false), 1000);
  assert.equal(loanRewardAmount({ payable: 1.2 }, 140000, false), 1680);
  assert.equal(loanRewardAmount({ payable: 1.2 }, 12345, false), 148.14);
});

test('a super agent also gets the SA Differ rate, an agent does not', () => {
  const bracket = { payable: 1, agencyOverridePct: 0.5 };
  assert.equal(loanRewardAmount(bracket, 100000, true), 1500);
  assert.equal(loanRewardAmount(bracket, 100000, false), 1000);
});

test('a loan rate is shown exactly: 1.5% + 0.125% is 1.625%, not 1.63%', () => {
  assert.equal(ownLeadReward({ payable: 1.5, agencyOverridePct: 0.125 }, 'loan', true), 1.625);
  assert.equal(ownLeadReward({ payable: 1.1255, subAgentShare: 0.1 }, 'loan', true), 1.1255);
  assert.equal(ownLeadReward({ payable: 0.1, agencyOverridePct: 0.2 }, 'loan', true), 0.3);
  assert.equal(ownLeadReward({ payable: 100.129 }, 'credit_card', false), 100.13);
});

test('no AED amount without a loan amount, a tier or a rate', () => {
  for (const amount of [null, undefined, '', 0, -5]) assert.equal(loanRewardAmount({ payable: 1 }, amount, false), null);
  assert.equal(loanRewardAmount(null, 100000, false), null);
  assert.equal(loanRewardAmount({ payable: 0 }, 100000, false), null);
});

test('a small agency gets its own amount: payable already is the whole of it', () => {
  const card = { payable: 100, agencyOverride: 0, agencyOverridePct: 0, subAgentShare: 40 };
  assert.equal(ownLeadReward(card, 'credit_card', true), 100);
  assert.equal(ownLeadReward({ ...card, payable: 1.2 }, 'loan', true), 1.2);
  assert.equal(loanRewardAmount({ ...card, payable: 1.2 }, 500000, true), 6000);
});

test('what an agent\'s lead leaves for its super agent (SA Differ) or small agency (its share)', () => {
  assert.equal(agentLeadShare({ payable: 60, agencyOverride: 10 }), 10);
  assert.equal(agentLeadShare({ payable: 100, agencyOverride: 0, subAgentShare: 40 }), 40);
  assert.equal(agentLeadShare({ payable: 50, agencyOverride: 0, subAgentShare: 0 }), 0);
  assert.equal(agentLeadShare({ payable: 60 }), 0);
});

test('agent amounts: the agency keeps the rest of its own amount', () => {
  const level = { total: 100, agentAmount: 60, ownAgentAmount: null };
  assert.deepEqual(agentAmountState(level, null), { keeps: 40, tooHigh: false });
  assert.deepEqual(agentAmountState(level, 75), { keeps: 25, tooHigh: false });
  assert.deepEqual(agentAmountState(level, 0), { keeps: 100, tooHigh: false });
  assert.deepEqual(agentAmountState(level, 100), { keeps: 0, tooHigh: false });
  assert.deepEqual(agentAmountState({ total: 1.2, agentAmount: 0.5, ownAgentAmount: 0.5 }, 0.7), { keeps: 0.5, tooHigh: false });
});

test('agent amounts: above the agency amount is not allowed', () => {
  assert.deepEqual(agentAmountState({ total: 100, agentAmount: 60, ownAgentAmount: null }, 100.5), { keeps: 0, tooHigh: true });
  // MySilah lowered the agency amount below the agent amount: agents get no more than the agency.
  assert.deepEqual(agentAmountState({ total: 50, agentAmount: 50, ownAgentAmount: 60 }, 60), { keeps: 0, tooHigh: true });
});

test('agent amounts: a cleared own amount is not known until it is saved', () => {
  assert.deepEqual(agentAmountState({ total: 100, agentAmount: 75, ownAgentAmount: 75 }, null), { keeps: null, tooHigh: false });
});
