// The money on a lead: what is due, what was paid, what was taken back.
//
// A lead has two payments of its own: the agent's commission (commission,
// commissionStatus) and the partner's share (agencyOverride*). A small agency's
// lead can have a third one, its extra in a paid monthly slab bonus (slabBonus).
// Once one is paid its amount is never rewritten, also not when the product pays
// something else today. When less is due later (a lower loan amount, a rejection),
// *TakenBack becomes "paid minus due" and the person's debt (User.clawbackDue)
// moves by the change only, in both directions, so nothing is ever taken twice.
//
// See docs/superpowers/specs/2026-12-29-small-agency-design.md, "Money safety".
const User = require('../models/User');
const PayoutCorrection = require('../models/PayoutCorrection');
const { saveTogether } = require('../utils/saveTogether');

const round = (n) => Math.round((Number(n) || 0) * 100) / 100;
const idOf = (x) => (x ? String(x._id || x) : null);

const takenBackFor = (paid, due) => round(Math.min(round(paid), Math.max(0, round(paid) - round(due))));

const PAID_ONCE = ['paid', 'clawed_back'];
const hasSlabExtra = (lead) => (lead.slabBonus?.extra || 0) > 0;
const hasPaidPart = (lead) =>
  PAID_ONCE.includes(lead.commissionStatus) || PAID_ONCE.includes(lead.agencyOverrideStatus) || hasSlabExtra(lead);

// The processing agency paid the bank's commission: that amount is what it paid.
const isBankMoneyIn = (lead) => ['agency_paid', 'received'].includes(lead.agencyPaymentStatus);

const PAID_PART_MESSAGE = 'Money was already paid for this lead, so this cannot be changed';
const JUST_CHANGED_MESSAGE = 'This lead was changed at the same moment. Please try again.';

const addMove = (lead, userId, amount, reason) => {
  if (!round(amount) || !userId) return;
  lead.$locals.debtMoves = [...(lead.$locals.debtMoves || []), { userId, amount: round(amount), reason, lead: lead._id }];
};

// A hold that was not released was never paid out.
const paidCommission = (lead) => round((lead.commission || 0) - (lead.holdReleased ? 0 : (lead.holdAmount || 0)));

const setCommissionTakenBack = (lead, due, reason) => {
  const now = takenBackFor(paidCommission(lead), due);
  addMove(lead, idOf(lead.agent), now - (lead.commissionTakenBack || 0), reason);
  lead.commissionTakenBack = now;
};
const setShareTakenBack = (lead, due, reason) => {
  const now = takenBackFor(lead.agencyOverrideAmount, due);
  addMove(lead, idOf(lead.agencyOverrideAgency), now - (lead.agencyOverrideTakenBack || 0), reason);
  lead.agencyOverrideTakenBack = now;
};

// What is still due of a paid amount: all of it, on half the loan it was paid for
// half of it. Today's price of the product is not looked at, nor (for the slab
// extra) the slab: the rest of a paid month stays as it was paid.
const stillDue = (lead, paid, paidForLoan) =>
  (lead.productType === 'loan' && paidForLoan > 0 ? paid * Math.min(1, (lead.loanAmount || 0) / paidForLoan) : paid);
const slabExtraDue = (lead) => stillDue(lead, lead.slabBonus.extra, lead.slabBonus.amount);
const commissionDue = (lead) => stillDue(lead, paidCommission(lead), lead.commissionLoanAmount);
// Leads from before the percentages have a flat share on loans.
const shareDue = (lead) => {
  const isFlat = !lead.smallAgency && (lead.commissionRuleVersion || 1) < 2;
  return isFlat ? lead.agencyOverrideAmount : stillDue(lead, lead.agencyOverrideAmount, lead.agencyOverrideLoanAmount);
};

// The first change of the loan amount after a payment: what was paid was for the amount before.
const keepPaidLoanAmount = (lead) => {
  const before = lead.$locals.moneyAsRead?.loanAmount;
  if (!before || before === lead.loanAmount) return;
  if (lead.commissionStatus === 'paid') lead.commissionLoanAmount ??= before;
  if (lead.agencyOverrideStatus === 'paid') lead.agencyOverrideLoanAmount ??= before;
};
const setSlabTakenBack = (lead, due, reason) => {
  if (!hasSlabExtra(lead)) return;
  const now = takenBackFor(lead.slabBonus.extra, due);
  addMove(lead, idOf(lead.smallAgency), now - (lead.slabBonus.takenBack || 0), reason);
  lead.slabBonus.takenBack = now;
};

/** Writes the amounts due now (resolveCommissions' answer) on the lead. */
const applyAmounts = (lead, { receivable, payable, agencyOverride = 0, agencyOverrideAgency = null }) => {
  const reason = 'Lead amount changed';
  // 0 with the money in: a rejection cleared it, and is being undone.
  if (!isBankMoneyIn(lead) || !lead.grossCommission) lead.grossCommission = receivable;
  keepPaidLoanAmount(lead);
  if (hasSlabExtra(lead)) setSlabTakenBack(lead, slabExtraDue(lead), reason);
  if (lead.commissionStatus === 'paid') setCommissionTakenBack(lead, commissionDue(lead), reason);
  else if (lead.commissionStatus !== 'clawed_back') {
    lead.commission = payable;
    // The bank's money is already here (that moment makes a commission payable, when
    // there is one): an amount that appears only now can be paid at once.
    const isWaiting = ['none', 'pending'].includes(lead.commissionStatus || 'none');
    if (payable > 0 && lead.agencyPaymentStatus === 'received' && isWaiting) lead.commissionStatus = 'payable';
  }

  if (lead.agencyOverrideStatus === 'paid') return setShareTakenBack(lead, shareDue(lead), reason);
  if (lead.agencyOverrideStatus === 'clawed_back') return undefined;
  // The share is there, and payable, from the approval on.
  const share = ['approved', 'disbursed'].includes(lead.status) ? agencyOverride : 0;
  lead.agencyOverrideAmount = share;
  lead.agencyOverrideAgency = share > 0 ? agencyOverrideAgency : null;
  lead.agencyOverrideStatus = share > 0 ? 'pending' : 'none';
  return undefined;
};

/** Nothing is due on a rejected lead: unpaid parts are cleared, paid ones are taken back. */
const applyRejection = (lead) => {
  const reason = 'Lead rejected';
  lead.grossCommission = 0;
  setSlabTakenBack(lead, 0, reason);
  if (lead.commissionStatus === 'paid') {
    setCommissionTakenBack(lead, 0, reason);
    if (!lead.holdReleased) lead.holdAmount = 0;
    lead.commissionStatus = 'clawed_back';
  } else if (lead.commissionStatus !== 'clawed_back') {
    lead.commission = 0;
    lead.commissionStatus = 'none';
  }
  if (lead.agencyOverrideStatus === 'paid') {
    setShareTakenBack(lead, 0, reason);
    lead.agencyOverrideStatus = 'clawed_back';
  } else if (lead.agencyOverrideStatus !== 'clawed_back') {
    lead.agencyOverrideAmount = 0;
    lead.agencyOverrideAgency = null;
    lead.agencyOverrideStatus = 'none';
  }
};

/** A rejection made by mistake: what it took back is paid again, not payable again. */
const restorePaid = (lead) => {
  if (lead.clawedBackAt) return;
  const reason = 'Rejection undone';
  if (hasSlabExtra(lead)) setSlabTakenBack(lead, slabExtraDue(lead), reason);
  if (lead.agencyOverrideStatus !== 'clawed_back') return;
  setShareTakenBack(lead, shareDue(lead), reason);
  lead.agencyOverrideStatus = 'paid';
};

// ---- saving ----

// Fields added later are missing on old leads: a default also matches "missing".
const asRead = (value, fallback) => (value === undefined || value === null || value === fallback ? { $in: [fallback, null] } : value);

const idAsRead = (product) => product?._id ?? product ?? null;

/** Remembers the money, and what it is worked out from, right after the lead was read (before any change). */
const watchMoney = (lead) => {
  if (!lead) return lead;
  lead.$locals.moneyAsRead = {
    status: lead.status,
    clawedBackAt: null,
    commissionStatus: asRead(lead.commissionStatus, 'none'),
    agencyOverrideStatus: asRead(lead.agencyOverrideStatus, 'none'),
    commissionTakenBack: asRead(lead.commissionTakenBack, 0),
    agencyOverrideTakenBack: asRead(lead.agencyOverrideTakenBack, 0),
    'slabBonus.payout': lead.slabBonus?.payout || null,
    'slabBonus.takenBack': asRead(lead.slabBonus?.takenBack, 0),
    holdAmount: asRead(lead.holdAmount, 0),
    holdReleased: asRead(lead.holdReleased, false),
    commission: asRead(lead.commission, 0),
    agencyOverrideAmount: asRead(lead.agencyOverrideAmount, 0),
    loanAmount: lead.loanAmount ?? null,
    customerSalary: lead.customerSalary ?? null,
    cardProduct: idAsRead(lead.cardProduct),
    loanProduct: idAsRead(lead.loanProduct),
    accountProduct: idAsRead(lead.accountProduct),
  };
  return lead;
};

/**
 * One change of what a person owes MySilah. Up: a referral agency's wallet pays
 * first, the rest is clawbackDue. Down: clawbackDue first, never below 0; what
 * was already repaid goes back to the agency's wallet or becomes a correction.
 */
const moveDebt = async ({ userId, amount, reason, lead }, session) => {
  const person = await User.findById(userId).select('role clawbackDue bucketBalance').session(session).lean();
  if (!person) return;
  const isAgency = person.role === 'agency';
  if (amount > 0) {
    const fromWallet = isAgency ? Math.min(Math.max(0, person.bucketBalance || 0), amount) : 0;
    if (!fromWallet) {
      await User.updateOne({ _id: userId }, { $inc: { clawbackDue: amount } }, { session });
      return;
    }
    const rest = round(amount - fromWallet);
    const r = await User.updateOne(
      { _id: userId, bucketBalance: { $gte: fromWallet } },
      { $inc: { bucketBalance: -fromWallet, ...(rest > 0 ? { clawbackDue: rest } : {}) } },
      { session },
    );
    if (!r.matchedCount) throw new Error('The wallet changed at the same moment, please try again');
    return;
  }
  const back = -amount;
  // Not rounded: 1.01 is more than a debt of 1.0099999999999998, so it would never match.
  const fromDebt = Math.min(Math.max(0, person.clawbackDue || 0), back);
  if (fromDebt > 0) {
    const r = await User.updateOne({ _id: userId, clawbackDue: { $gte: fromDebt } }, { $inc: { clawbackDue: -fromDebt } }, { session });
    if (!r.matchedCount) throw new Error('The debt changed at the same moment, please try again');
  }
  const rest = round(back - fromDebt);
  if (!rest) return;
  if (isAgency) await User.updateOne({ _id: userId }, { $inc: { bucketBalance: rest } }, { session });
  else await PayoutCorrection.create([{ user: userId, lead, amount: rest, reason }], { session });
};

// One move per person: giving 2,000 back and taking 400 again is 1,600 back, not
// a correction to pay next to a new debt.
const netMoves = (moves = []) => {
  const byUser = new Map();
  for (const move of moves) {
    const before = byUser.get(move.userId);
    byUser.set(move.userId, { ...move, amount: round((before?.amount || 0) + move.amount), reason: before?.reason || move.reason });
  }
  return [...byUser.values()].filter((move) => move.amount !== 0);
};

/**
 * Saves a lead read with watchMoney, only while its money is still as it was
 * read (a payout or a clawback can land in between: see isSaveMiss in
 * clawback.service). With a debt to move, both are saved together or not at all;
 * `lead.$locals.movedDebts` then says whose debt moved, and by how much.
 */
const saveLeadMoney = async (lead, saveOptions = {}) => {
  if (lead.$locals.moneyAsRead) lead.$where = lead.$locals.moneyAsRead;
  const debtMoves = netMoves(lead.$locals.debtMoves);
  if (!debtMoves.length) {
    await lead.save(saveOptions);
  } else {
    await saveTogether(async (session) => {
      await lead.save({ ...saveOptions, session });
      for (const move of debtMoves) await moveDebt(move, session);
    });
    lead.$locals.debtMoves = [];
  }
  lead.$locals.movedDebts = debtMoves; // for the message to these people
  // A later save of the same document must not compare with the old state.
  lead.$where = undefined;
  return lead;
};

module.exports = {
  PAID_PART_MESSAGE,
  JUST_CHANGED_MESSAGE,
  takenBackFor,
  hasPaidPart,
  isBankMoneyIn,
  applyAmounts,
  applyRejection,
  restorePaid,
  watchMoney,
  saveLeadMoney,
  moveDebt,
};
