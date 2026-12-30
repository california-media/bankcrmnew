import test from 'node:test';
import assert from 'node:assert/strict';
import { agentPaidRows, filterClawbacks, clawbackTotals, clawbackWalletSplit } from './clawbackViews.js';

test('agentPaidRows: payout amount is what was sent, with the clawback taken', () => {
  const rows = agentPaidRows([{
    _id: 'l1', commission: 1000, holdAmount: 0, commissionPaidAt: '2026-11-01',
    payoutHistory: [{ amount: 600, clawbackDeducted: 400 }],
  }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]._type, 'payout');
  assert.equal(rows[0]._amount, 600);
  assert.equal(rows[0]._clawbackDeducted, 400);
  assert.equal(rows[0]._rowKey, 'l1_pay');
});

test('agentPaidRows: an old lead without a payout history keeps commission minus hold', () => {
  const [row] = agentPaidRows([{ _id: 'l1', commission: 1000, holdAmount: 200, commissionPaidAt: '2026-11-01' }]);
  assert.equal(row._amount, 800);
  assert.equal(row._clawbackDeducted, 0);
});

test('agentPaidRows: a released hold is its own row, minus what clawback took from it', () => {
  const rows = agentPaidRows([{
    _id: 'l1', commission: 1000, holdAmount: 200, holdReleased: true, holdClawbackDeducted: 50,
    commissionPaidAt: '2026-10-01', holdReleasedAt: '2026-12-01',
  }]);
  assert.deepEqual(rows.map((r) => [r._type, r._amount, r._clawbackDeducted]), [
    ['hold_release', 150, 50],
    ['payout', 800, 0],
  ]);
});

test('agentPaidRows: an unreleased hold has no release row; rows are newest first', () => {
  const rows = agentPaidRows([
    { _id: 'old', commission: 100, commissionPaidAt: '2026-01-01' },
    { _id: 'new', commission: 100, holdAmount: 10, holdReleased: false, commissionPaidAt: '2026-06-01' },
    { _id: 'nodate', commission: 100 },
  ]);
  assert.deepEqual(rows.map((r) => r._id), ['new', 'old', 'nodate']);
});

const cb = (over) => ({
  createdAt: '2026-12-05T10:00:00Z',
  reason: 'Card closed',
  lead: { leadNumber: 'LD-1', customerName: 'Claire' },
  agency: { name: 'Prime' },
  agent: { name: 'Ali' },
  overrideRecipient: { name: 'Sara' },
  ...over,
});

test('filterClawbacks: empty search and no range keep every row', () => {
  const rows = [cb(), cb({ reason: 'x' })];
  assert.equal(filterClawbacks(rows, {}).length, 2);
  assert.equal(filterClawbacks(rows, { search: '  ', range: null }).length, 2);
  assert.equal(filterClawbacks(rows, { range: [null, null] }).length, 2);
});

test('filterClawbacks: search matches reason, lead, customer, agency, agent and super agent', () => {
  const rows = [cb(), cb({ reason: 'Fraud', lead: { leadNumber: 'LD-2', customerName: 'Omar' }, agency: { name: 'Zed' }, agent: { name: 'Bob' }, overrideRecipient: null })];
  assert.equal(filterClawbacks(rows, { search: 'fraud' }).length, 1);
  assert.equal(filterClawbacks(rows, { search: 'ld-2' }).length, 1);
  assert.equal(filterClawbacks(rows, { search: 'omar' }).length, 1);
  assert.equal(filterClawbacks(rows, { search: 'zed' }).length, 1);
  assert.equal(filterClawbacks(rows, { search: 'ali' }).length, 1);
  assert.equal(filterClawbacks(rows, { search: 'sara' }).length, 1);
});

test('filterClawbacks: a deleted lead or agent does not break search', () => {
  const rows = [cb({ lead: null, agent: null, agency: null, overrideRecipient: null })];
  assert.equal(filterClawbacks(rows, { search: 'card closed' }).length, 1);
  assert.equal(filterClawbacks(rows, { search: 'claire' }).length, 0);
});

test('filterClawbacks: date range is inclusive by day', () => {
  const rows = [
    cb({ createdAt: '2026-12-01T00:30:00' }),
    cb({ createdAt: '2026-12-03T23:30:00' }),
    cb({ createdAt: '2026-12-04T00:30:00' }),
  ];
  const range = [new Date('2026-12-01T15:00:00'), new Date('2026-12-03T08:00:00')];
  assert.equal(filterClawbacks(rows, { range }).length, 2);
});

test('clawbackTotals: sums refunds, what was lost and what is owed; missing amounts are 0', () => {
  const totals = clawbackTotals([
    { grossRefunded: 1000, agentLost: 0, agentHoldCancelled: 100, agentDebt: 400, overrideLost: 20, overrideDebt: 50 },
    { grossRefunded: 0, agentLost: 300 },
    {},
  ]);
  assert.deepEqual(totals, { count: 3, refunded: 1000, lost: 420, owes: 450 });
});

test('clawbackWalletSplit: a referral agency\'s wallet cover comes off what it owes', () => {
  const split = clawbackWalletSplit({
    agency: { _id: 'A' }, agent: { _id: 'G' }, overrideRecipient: { _id: 'R' },
    agentDebt: 500, overrideDebt: 300, overrideTakenFromWallet: 120,
  });
  assert.deepEqual(split, { agentTaken: 0, agentOwes: 500, overrideTaken: 120, overrideOwes: 180, agencyRest: 0 });
});

test('clawbackWalletSplit: on the agency\'s own lead its wallet cover comes off the agent debt', () => {
  const split = clawbackWalletSplit({
    agency: { _id: 'A' }, agent: { _id: 'A' }, agentDebt: 400, agencyTakenFromWallet: '150',
  });
  assert.deepEqual(split, { agentTaken: 150, agentOwes: 250, overrideTaken: 0, overrideOwes: 0, agencyRest: 0 });
});

test('clawbackWalletSplit: agency wallet cover goes to its own reward first, then an override it was paid', () => {
  const split = clawbackWalletSplit({
    agency: { _id: 'A' }, agent: { _id: 'A' }, overrideRecipient: { _id: 'A' },
    agentDebt: 100, overrideDebt: 200, agencyTakenFromWallet: 250,
  });
  assert.deepEqual(split, { agentTaken: 100, agentOwes: 0, overrideTaken: 150, overrideOwes: 50, agencyRest: 0 });
});

test('clawbackWalletSplit: an agency wallet take on someone else\'s debt is not put on their column', () => {
  const split = clawbackWalletSplit({
    agency: { _id: 'A' }, agent: { _id: 'G' }, agentDebt: 300, agencyTakenFromWallet: 80,
  });
  assert.deepEqual(split, { agentTaken: 0, agentOwes: 300, overrideTaken: 0, overrideOwes: 0, agencyRest: 80 });
});

test('clawbackWalletSplit: missing fields / deleted users count as 0', () => {
  const zero = { agentTaken: 0, agentOwes: 0, overrideTaken: 0, overrideOwes: 0, agencyRest: 0 };
  assert.deepEqual(clawbackWalletSplit({}), zero);
  assert.deepEqual(clawbackWalletSplit(null), zero);
  assert.deepEqual(clawbackWalletSplit({ agency: null, agent: null, agentDebt: 90 }), { ...zero, agentOwes: 90 });
});

test('filterClawbacks finds a small agency by its company', () => {
  const rows = [{ _id: 1, agent: { name: 'Omar Owner', companyName: 'City Finance LLC' } }, { _id: 2, overrideRecipient: { name: 'Omar', companyName: 'City Finance LLC' } }, { _id: 3, agent: { name: 'Nora' } }];
  assert.deepEqual(filterClawbacks(rows, { search: 'city finance' }).map((r) => r._id), [1, 2]);
});
