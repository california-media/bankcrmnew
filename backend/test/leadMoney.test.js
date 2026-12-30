const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const User = require('../models/User');
const PayoutCorrection = require('../models/PayoutCorrection');
const m = require('../services/leadMoney.service');
const { isSaveMiss } = require('../services/clawback.service');

// Paid stays paid; what is taken back is always "paid minus what is due now".
// No DB is touched: saves, debts and transactions are stubbed.

const AGENT = 'dddddddddddddddddddddddd';
const SUPER = 'ffffffffffffffffffffffff';
const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';

const loan = (extra = {}) => Lead.hydrate({
  _id: '5aaaaaaaaaaaaaaaaaaaaaa1', customerName: 'Claire', phone: '971500000000', productType: 'loan', status: 'approved',
  agent: AGENT, superAgent: SUPER, loanAmount: 500000, commissionRuleVersion: 2,
  grossCommission: 5000, commission: 3000, commissionStatus: 'pending',
  agencyOverrideAgency: SUPER, agencyOverrideAmount: 2000, agencyOverrideStatus: 'paid', ...extra,
});
const amounts = (share, commission = 3000) => ({ receivable: 5000, payable: commission, agencyOverride: share, agencyOverrideAgency: SUPER });
const moves = (lead) => (lead.$locals.debtMoves || []).map((x) => [x.userId, x.amount]);

test('takenBackFor: paid minus due, between 0 and paid, rounded to 2 decimals', () => {
  assert.equal(m.takenBackFor(2000, 200), 1800);
  assert.equal(m.takenBackFor(2000, 2400), 0);
  assert.equal(m.takenBackFor(2000, -5), 2000);
  assert.equal(m.takenBackFor(0.3, 0.1), 0.2);
  assert.equal(m.takenBackFor(undefined, 0), 0);
});

// A changed loan amount, as the controllers do it. `share` = what today's product gives.
const loanAmountTo = (lead, loanAmount, share = 0, commission = 0) => {
  m.watchMoney(lead);
  lead.loanAmount = loanAmount;
  m.applyAmounts(lead, amounts(share, commission));
};

test('a loan amount typed wrong and corrected leaves nothing taken back', () => {
  const lead = loan();
  loanAmountTo(lead, 50000, 200);
  assert.equal(lead.agencyOverrideTakenBack, 1800);
  loanAmountTo(lead, 500000, 2000);
  assert.equal(lead.agencyOverrideTakenBack, 0);
  assert.equal(lead.agencyOverrideAmount, 2000);
  assert.equal(lead.agencyOverrideStatus, 'paid');
  assert.deepEqual(moves(lead), [[SUPER, 1800], [SUPER, -1800]]);
});

test('lowered, then rejected: exactly what was paid is taken back', () => {
  const lead = loan();
  loanAmountTo(lead, 400000, 1600);
  m.applyRejection(lead);
  assert.deepEqual(moves(lead), [[SUPER, 400], [SUPER, 1600]]);
  assert.equal(lead.agencyOverrideStatus, 'clawed_back');
  assert.equal(lead.agencyOverrideAmount, 2000);
  assert.equal(lead.agencyOverrideTakenBack, 2000);
  assert.equal(lead.commission, 0);
  assert.equal(lead.commissionStatus, 'none');
  assert.equal(lead.grossCommission, 0);
  m.applyRejection(lead);
  assert.equal(moves(lead).length, 2, 'a second rejection moves nothing');
});

test('a higher amount adds nothing to what was already paid', () => {
  const lead = loan();
  loanAmountTo(lead, 600000, 2400);
  assert.deepEqual(moves(lead), []);
  assert.equal(lead.agencyOverrideAmount, 2000);
});

test('what was paid never follows a new price of the product', () => {
  const card = loan({ productType: 'credit_card', loanAmount: undefined, commission: 60, commissionStatus: 'paid', agencyOverrideAmount: 10 });
  m.applyAmounts(card, amounts(4, 45));
  assert.deepEqual([card.commission, card.commissionTakenBack, card.agencyOverrideAmount, card.agencyOverrideTakenBack], [60, 0, 10, 0]);
  const same = loan({ commissionStatus: 'paid' });
  loanAmountTo(same, 500000, 1000, 1500);
  assert.deepEqual([same.commissionTakenBack, same.agencyOverrideTakenBack], [0, 0]);
  loanAmountTo(same, 250000, 100, 100);
  assert.deepEqual([same.commissionTakenBack, same.agencyOverrideTakenBack], [1500, 1000], 'half the loan, half of what was paid');
  assert.deepEqual(moves(card), []);
});

test('each part keeps the loan amount it was paid for', () => {
  const lead = loan(); // the share is paid for 500,000
  loanAmountTo(lead, 400000, 1600, 2400);
  lead.commissionStatus = 'paid'; // the commission for 400,000
  loanAmountTo(lead, 200000, 800, 1200);
  assert.deepEqual([lead.commissionTakenBack, lead.agencyOverrideTakenBack], [1200, 1200]);
  loanAmountTo(lead, 450000, 1800, 2700);
  assert.deepEqual([lead.commissionTakenBack, lead.agencyOverrideTakenBack], [0, 200]);
});

test('an old lead has a flat share on loans: the loan amount does not change it', () => {
  const lead = loan({ commissionRuleVersion: 1 });
  loanAmountTo(lead, 250000, 2000, 1500);
  assert.equal(lead.agencyOverrideTakenBack, 0);
});

test('the bank money is here already: a commission that appears late can be paid', () => {
  const late = (extra) => { const lead = loan({ commission: 0, agencyPaymentStatus: 'received', agencyOverrideStatus: 'none', ...extra }); m.applyAmounts(lead, amounts(0, 60)); return lead.commissionStatus; };
  assert.equal(late({ commissionStatus: 'pending' }), 'payable');
  assert.equal(late({ commissionStatus: 'none' }), 'payable');
  assert.equal(late({ commissionStatus: 'pending', agencyPaymentStatus: 'agency_paid' }), 'pending');
  const none = loan({ agencyPaymentStatus: 'received' });
  m.applyAmounts(none, amounts(0, 0));
  assert.equal(none.commissionStatus, 'pending', 'nothing to pay');
});

test('a paid commission follows the same rule; an unreleased hold was never paid', () => {
  const lead = loan({ productType: 'credit_card', commission: 400, commissionStatus: 'paid', holdAmount: 100, agencyOverrideStatus: 'none', agencyOverrideAmount: 0 });
  m.applyRejection(lead);
  assert.deepEqual(moves(lead), [[AGENT, 300]]);
  assert.equal(lead.commissionStatus, 'clawed_back');
  assert.equal(lead.holdAmount, 0);
});

test('unpaid parts are simply written again', () => {
  const lead = loan({ agencyOverrideStatus: 'pending' });
  m.applyAmounts(lead, amounts(1600, 2500));
  assert.equal(lead.agencyOverrideAmount, 1600);
  assert.equal(lead.commission, 2500);
  assert.deepEqual(moves(lead), []);
});

test('a share that appears late can be paid, one that disappears cannot', () => {
  const lead = loan({ agencyOverrideStatus: 'none', agencyOverrideAmount: 0, agencyOverrideAgency: null });
  m.applyAmounts(lead, amounts(150));
  assert.equal(lead.agencyOverrideStatus, 'pending');
  m.applyAmounts(lead, { ...amounts(0), agencyOverrideAgency: null });
  assert.equal(lead.agencyOverrideStatus, 'none');
  const open = loan({ status: 'submitted', agencyOverrideStatus: 'none', agencyOverrideAmount: 0 });
  m.applyAmounts(open, amounts(150));
  assert.equal(open.agencyOverrideStatus, 'none', 'not payable before approval');
});

test('restorePaid puts the share back to paid and gives the money back', () => {
  const lead = loan();
  m.applyRejection(lead);
  m.restorePaid(lead);
  assert.equal(lead.agencyOverrideStatus, 'paid');
  assert.equal(lead.agencyOverrideTakenBack, 0);
  assert.deepEqual(moves(lead), [[SUPER, 2000], [SUPER, -2000]]);
  const clawed = loan({ clawedBackAt: new Date(), agencyOverrideStatus: 'clawed_back' });
  m.restorePaid(clawed);
  assert.equal(clawed.agencyOverrideStatus, 'clawed_back', 'a real clawback is never undone here');
});

test('restorePaid: the loan was lowered before the rejection, so only that part comes back', () => {
  const lead = loan();
  loanAmountTo(lead, 400000, 1600);
  m.applyRejection(lead);
  m.restorePaid(lead);
  assert.equal(lead.agencyOverrideTakenBack, 400);
  assert.deepEqual(moves(lead), [[SUPER, 400], [SUPER, 1600], [SUPER, -1600]]);
});

test('hasPaidPart: paid or taken back after being paid', () => {
  assert.equal(m.hasPaidPart(loan()), true);
  assert.equal(m.hasPaidPart(loan({ agencyOverrideStatus: 'clawed_back' })), true);
  assert.equal(m.hasPaidPart(loan({ agencyOverrideStatus: 'pending' })), false);
  assert.equal(m.hasPaidPart(loan({ agencyOverrideStatus: 'none', commissionStatus: 'paid' })), true);
});

const stubSave = (t, saves) => t.mock.method(Lead.prototype, 'save', async function save(opts) { saves.push({ where: this.$where, session: opts?.session }); return this; });

test('saveLeadMoney: saved only while the money is as it was read; no transaction when no debt moves', async (t) => {
  const saves = [];
  stubSave(t, saves);
  const tx = t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  const lead = m.watchMoney(loan({ agencyOverrideStatus: 'pending', status: 'assigned' }));
  lead.status = 'approved';
  m.applyAmounts(lead, amounts(1600));
  await m.saveLeadMoney(lead);
  assert.equal(tx.mock.callCount(), 0);
  assert.deepEqual(saves[0].where, {
    status: 'assigned', clawedBackAt: null, commissionStatus: 'pending', agencyOverrideStatus: 'pending',
    agencyOverrideTakenBack: { $in: [0, null] }, commissionTakenBack: { $in: [0, null] },
    'slabBonus.payout': null, 'slabBonus.takenBack': { $in: [0, null] },
    holdAmount: { $in: [0, null] }, holdReleased: { $in: [false, null] },
    commission: 3000, agencyOverrideAmount: 2000, loanAmount: 500000, customerSalary: null,
    cardProduct: null, loanProduct: null, accountProduct: null,
  });
});

test('the guard compares what the amounts were worked out from, also with a filled-in product', async (t) => {
  const saves = [];
  stubSave(t, saves);
  const product = new mongoose.Types.ObjectId();
  await m.saveLeadMoney(m.watchMoney(loan({ loanProduct: product, customerSalary: 9000, holdAmount: 40, holdReleased: true })));
  const { where } = saves[0];
  assert.ok(where.loanProduct instanceof mongoose.Types.ObjectId);
  assert.equal(String(where.loanProduct), String(product));
  assert.deepEqual([where.customerSalary, where.holdAmount, where.holdReleased], [9000, 40, true]);
});

test('an old lead without the status fields still saves', async (t) => {
  const saves = [];
  stubSave(t, saves);
  const lead = m.watchMoney(loan({ commissionStatus: undefined, agencyOverrideStatus: undefined }));
  await m.saveLeadMoney(lead);
  assert.deepEqual(saves[0].where.agencyOverrideStatus, { $in: ['none', null] });
  assert.deepEqual(saves[0].where.commissionStatus, { $in: ['none', null] });
});

test('with a debt move the lead and the debt are saved in one transaction', async (t) => {
  const saves = [];
  stubSave(t, saves);
  t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  t.mock.method(User, 'findById', () => { const c = { select: () => c, session: () => c, lean: async () => ({ role: 'agent', clawbackDue: 0 }) }; return c; });
  const updates = [];
  t.mock.method(User, 'updateOne', async (...a) => { updates.push(a); return { matchedCount: 1 }; });
  const lead = m.watchMoney(loan());
  m.applyRejection(lead);
  await m.saveLeadMoney(lead);
  assert.equal(saves[0].session, 'S');
  assert.deepEqual(updates[0], [{ _id: SUPER }, { $inc: { clawbackDue: 2000 } }, { session: 'S' }]);
  assert.equal(lead.$locals.debtMoves.length, 0, 'moved once');
});

test('a save miss moves no debt and can be recognised', async (t) => {
  const missed = new mongoose.Error.DocumentNotFoundError('x');
  t.mock.method(Lead.prototype, 'save', async () => { throw missed; });
  t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  const debt = t.mock.method(User, 'updateOne', async () => ({ matchedCount: 1 }));
  const lead = m.watchMoney(loan());
  m.applyRejection(lead);
  await assert.rejects(m.saveLeadMoney(lead), (err) => isSaveMiss(err));
  assert.equal(debt.mock.callCount(), 0);
});

const stubPerson = (t, person) => {
  const updates = []; const corrections = [];
  t.mock.method(User, 'findById', () => { const c = { select: () => c, session: () => c, lean: async () => person }; return c; });
  t.mock.method(User, 'updateOne', async (...a) => { updates.push(a); return { matchedCount: 1 }; });
  t.mock.method(PayoutCorrection, 'create', async (docs) => { corrections.push(...docs); return docs; });
  return { updates, corrections };
};

test('giving back: the debt goes down, never below 0, the rest becomes a correction', async (t) => {
  const { updates, corrections } = stubPerson(t, { role: 'agent', clawbackDue: 30 });
  await m.moveDebt({ userId: SUPER, amount: -50, reason: 'Rejection undone', lead: 'L1' }, 'S');
  assert.deepEqual(updates, [[{ _id: SUPER, clawbackDue: { $gte: 30 } }, { $inc: { clawbackDue: -30 } }, { session: 'S' }]]);
  assert.deepEqual(corrections, [{ user: SUPER, lead: 'L1', amount: 20, reason: 'Rejection undone' }]);
});

test('giving back with a rounding rest in the debt: the condition can still match', async (t) => {
  const owed = 1.01 + 1 - 1; // 1.0099999999999998, as $inc leaves it
  const { updates, corrections } = stubPerson(t, { role: 'agent', clawbackDue: owed });
  await m.moveDebt({ userId: SUPER, amount: -1.01, reason: 'r', lead: 'L1' }, 'S');
  assert.ok(updates[0][0].clawbackDue.$gte <= owed);
  assert.equal(corrections.length, 0);
});

test('giving back when nothing is owed any more: only a correction', async (t) => {
  const { updates, corrections } = stubPerson(t, { role: 'agent', clawbackDue: 0 });
  await m.moveDebt({ userId: SUPER, amount: -50, reason: 'r', lead: 'L1' }, 'S');
  assert.equal(updates.length, 0);
  assert.equal(corrections[0].amount, 50);
});

test('a referral agency: its wallet pays first and gets the money back', async (t) => {
  const { updates, corrections } = stubPerson(t, { role: 'agency', clawbackDue: 0, bucketBalance: 30 });
  await m.moveDebt({ userId: AGENCY, amount: 50, reason: 'r', lead: 'L1' }, 'S');
  assert.deepEqual(updates[0], [{ _id: AGENCY, bucketBalance: { $gte: 30 } }, { $inc: { bucketBalance: -30, clawbackDue: 20 } }, { session: 'S' }]);
  await m.moveDebt({ userId: AGENCY, amount: -50, reason: 'r', lead: 'L1' }, 'S');
  assert.deepEqual(updates[1], [{ _id: AGENCY }, { $inc: { bucketBalance: 50 } }, { session: 'S' }]);
  assert.equal(corrections.length, 0);
});

test('moves of one person are netted: 2,000 back and 400 taken again is one move of 1,600', async (t) => {
  stubSave(t, []);
  t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  const { updates, corrections } = stubPerson(t, { role: 'agent', clawbackDue: 500 });
  const lead = m.watchMoney(loan({ status: 'approved', agencyOverrideStatus: 'clawed_back', agencyOverrideTakenBack: 2000 }));
  m.restorePaid(lead);
  lead.loanAmount = 400000;
  m.applyAmounts(lead, amounts(1600));
  await m.saveLeadMoney(lead);
  assert.deepEqual(updates.map((u) => u[1].$inc.clawbackDue), [-500]);
  assert.deepEqual(corrections.map((c) => [c.amount, c.reason]), [[1100, 'Rejection undone']]);
});

// ---- the slab extra of a paid month (the third payment on a lead) ----

const SMALL = 'eeeeeeeeeeeeeeeeeeeeeeee';
const PAYOUT = 'cccccccccccccccccccccccc';
const withExtra = (extra = {}) => loan({
  superAgent: SMALL, smallAgency: SMALL, agencyOverrideAgency: SMALL, agencyOverrideStatus: 'pending',
  slabBonus: { payout: PAYOUT, month: '2026-11', extra: 500, amount: 500000, takenBack: 0 }, ...extra,
});

test('a paid slab extra is a paid part: the lead cannot start again', () => {
  assert.equal(m.hasPaidPart(withExtra()), true);
  assert.equal(m.hasPaidPart(withExtra({ slabBonus: undefined })), false);
  assert.equal(m.hasPaidPart(withExtra({ slabBonus: { payout: PAYOUT, month: '2026-11', extra: 0 } })), false);
});

test('half the loan, half the extra; corrected again: nothing owed; a higher loan adds nothing', () => {
  const lead = withExtra();
  const change = (loanAmount) => { lead.loanAmount = loanAmount; m.applyAmounts(lead, { ...amounts(1000), agencyOverrideAgency: SMALL }); return lead.slabBonus.takenBack; };
  assert.equal(change(250000), 250);
  assert.equal(change(900000), 0);
  assert.equal(change(500000), 0);
  assert.deepEqual(moves(lead), [[SMALL, 250], [SMALL, -250]]);
  assert.equal(lead.slabBonus.extra, 500, 'what was paid stays');
});

test('rejected: the own extra is taken back once, undone: it is given back', () => {
  const lead = withExtra({ loanAmount: 250000 });
  m.applyRejection(lead);
  m.applyRejection(lead);
  assert.equal(lead.slabBonus.takenBack, 500);
  assert.deepEqual(moves(lead), [[SMALL, 500]]);
  m.restorePaid(lead);
  assert.equal(lead.slabBonus.takenBack, 250, 'the loan is still half of what was paid for');
  assert.deepEqual(moves(lead), [[SMALL, 500], [SMALL, -250]]);
});

test('a card has its whole extra or nothing', () => {
  const lead = withExtra({ productType: 'credit_card', loanAmount: undefined, slabBonus: { payout: PAYOUT, month: '2026-11', extra: 50, amount: 0, takenBack: 0 } });
  m.applyAmounts(lead, { ...amounts(1000), agencyOverrideAgency: SMALL });
  assert.equal(lead.slabBonus.takenBack, 0);
  m.applyRejection(lead);
  assert.equal(lead.slabBonus.takenBack, 50);
});

test('the save misses when the bonus was paid after the lead was read', async (t) => {
  let where;
  t.mock.method(Lead.prototype, 'save', async function save() { where = this.$where; });
  const lead = m.watchMoney(withExtra({ slabBonus: undefined, agencyOverrideStatus: 'pending' }));
  await m.saveLeadMoney(lead);
  assert.equal(where['slabBonus.payout'], null);
  assert.deepEqual(where['slabBonus.takenBack'], { $in: [0, null] });
  await m.saveLeadMoney(m.watchMoney(withExtra()));
  assert.equal(String(where['slabBonus.payout']), PAYOUT);
});
