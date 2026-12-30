// Clawback rules: the period, the window and who loses or owes what (pure), and
// how a payout repays a person's clawback debt (takeFromDue / payOnLead, I/O),
// how an agency's wallet repays its own (creditWallet / takeFromWallet, I/O).
// See docs/superpowers/specs/2026-11-20-clawback-design.md in the app repo.
const mongoose = require('mongoose');
const { dubaiDayKey } = require('../utils/coins');
const User = require('../models/User');
const Invoice = require('../models/Invoice');

const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000;
const CLAWED_BACK_MESSAGE = 'This lead was clawed back';
// The agency sent its payment for the lead but admin has not confirmed it yet:
// a clawback now would refund money MySilah may never have received.
const AWAITING_CONFIRMATION_MESSAGE = 'Wait until admin confirms your payment for this lead';
const PERIOD_ENDED_MESSAGE = 'The clawback period for this lead has ended';

const money = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Number(n)) : 0);
const idOf = (x) => (x ? String(x._id || x) : null);

const isClawedBack = (lead) => !!lead?.clawedBackAt;

// Same formula markCommissionPaid uses.
const clawbackPeriodDays = (card) => card?.clawbackDays || card?.clawbackMonths * 30 || 90;

const latestApprovalAt = (lead) => {
  let latest = null;
  for (const h of lead?.statusHistory || []) {
    // An approval put back by Undo Rejection keeps the original date.
    if (h.status !== 'approved' || !h.changedAt || h.restored) continue;
    const at = new Date(h.changedAt);
    if (!latest || at > latest) latest = at;
  }
  return latest;
};

const refuse = (reason) => ({ allowed: false, until: null, reason });

// `invoicePaid`: the lead is on an invoice admin marked paid. That IS admin's
// confirmation of the agency's payment, so agency_paid does not block it then.
const clawbackWindow = (lead, card, now, { invoicePaid = false } = {}) => {
  if (lead.productType !== 'credit_card') return refuse('Only credit card leads can be clawed back');
  if (!['approved', 'disbursed'].includes(lead.status)) return refuse('Only approved leads can be clawed back');
  if (isClawedBack(lead)) return refuse('This lead was already clawed back');
  const approvedAt = latestApprovalAt(lead);
  if (!approvedAt) return refuse('This lead has no approval date');
  // Last allowed Dubai day = approval Dubai day + period; it ends at 23:59:59.999 Dubai.
  const [y, m, d] = dubaiDayKey(approvedAt).split('-').map(Number);
  const until = new Date(Date.UTC(y, m - 1, d + clawbackPeriodDays(card) + 1) - DUBAI_OFFSET_MS - 1);
  if (now > until) return { allowed: false, until, reason: PERIOD_ENDED_MESSAGE };
  if (lead.agencyPaymentStatus === 'agency_paid' && !invoicePaid) {
    return { allowed: false, until, reason: AWAITING_CONFIRMATION_MESSAGE };
  }
  return { allowed: true, until, reason: null };
};

// `invoicePaid`: the lead is on an invoice admin marked paid (the agency paid by
// bank transfer). It counts as paid by the agency whatever agencyPaymentStatus
// says; a lead both on a paid invoice and received is still refunded once.
const planClawback = (lead, { clawingAgencyId, invoicePaid = false }) => {
  const commission = money(lead.commission);
  const gross = money(lead.grossCommission);
  const agentId = idOf(lead.agent);

  const agent = { userId: agentId, lost: 0, holdCancelled: 0, debt: 0 };
  if (agentId) {
    if (lead.commissionStatus === 'paid') {
      agent.holdCancelled = lead.holdReleased ? 0 : Math.min(money(lead.holdAmount), commission);
      agent.debt = money(commission - agent.holdCancelled - money(lead.commissionTakenBack));
    } else if (lead.commissionStatus !== 'clawed_back') {
      agent.lost = commission;
    }
  }

  const unpaid = !invoicePaid && (!lead.agencyPaymentStatus || lead.agencyPaymentStatus === 'pending');

  const recipientId = idOf(lead.agencyOverrideAgency);
  // A paid share, less what was already taken back since (services/leadMoney.service).
  const overrideAmount = money(money(lead.agencyOverrideAmount) - (lead.agencyOverrideStatus === 'paid' ? money(lead.agencyOverrideTakenBack) : 0));
  const override = { userId: recipientId, lost: 0, debt: 0 };
  // Override already paid to the clawing agency itself: netted against its
  // refund; what the refund cannot cover (unpaid lead, override > gross) is debt.
  let netted = 0;
  if (recipientId) {
    if (lead.agencyOverrideStatus === 'pending') {
      override.lost = overrideAmount;
    } else if (lead.agencyOverrideStatus === 'paid') {
      if (recipientId === String(clawingAgencyId)) netted = unpaid ? 0 : Math.min(gross, overrideAmount);
      override.debt = overrideAmount - netted;
    }
  }

  let refund = unpaid ? 0 : gross - netted;
  // The agency's own lead (it is the agent): what it was paid as the agent is
  // netted against what is left of its refund the same way; what the refund
  // cannot cover stays as debt. agent.debt is what is still owed after this.
  if (agentId && agentId === String(clawingAgencyId) && refund > 0 && agent.debt > 0) {
    const fromRefund = Math.min(refund, agent.debt);
    agent.debt -= fromRefund;
    refund -= fromRefund;
    netted += fromRefund;
  }

  // The clawing agency's own money only (D17): `netted` = kept from its refund
  // to cover a reward it had received itself (override + own lead); `owes` =
  // what of those rewards the refund could not cover (its clawback debt).
  const clawing = String(clawingAgencyId);
  const owes = (agentId === clawing ? agent.debt : 0) + (recipientId === clawing ? override.debt : 0);
  const agency = unpaid
    ? { paymentStatus: 'cancelled', refund: 0, netted, owes }
    : { paymentStatus: 'refunded', refund, netted, owes };

  return { agent, override, agency };
};

// What of `owes` the agency's wallet covers right now: never more than a
// positive balance (a wallet at 0 or below covers nothing).
const walletCover = (balance, owes) => Math.min(money(balance), money(owes));

// A payout first covers what the person owes; the rest is sent.
const splitPayout = (net, due) => {
  const deducted = Math.min(money(net), money(due));
  return { deducted, sent: money(net) - deducted };
};

// Takes what `userId` owes MySilah out of a payout of `net`. The debt only goes
// down by what is still there (conditional $inc, never below 0); if another
// payout changed it between the read and the write, reads once more and retries.
// Still racing after that: takes nothing, the debt waits for the next payout.
const takeFromDue = async (userId, net) => {
  if (!userId) return splitPayout(net, 0);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const user = await User.findById(userId).select('clawbackDue').lean();
    const split = splitPayout(net, user?.clawbackDue);
    if (!split.deducted) return split;
    const r = await User.updateOne(
      { _id: userId, clawbackDue: { $gte: split.deducted } },
      { $inc: { clawbackDue: -split.deducted } },
    );
    if (r.matchedCount > 0) return split;
  }
  return splitPayout(net, 0);
};

// Undoes a takeFromDue whose payout did not land.
const putBackDue = async (userId, amount) => {
  if (userId && amount > 0) await User.updateOne({ _id: userId }, { $inc: { clawbackDue: amount } });
};

const NOT_ENOUGH_IN_WALLET = 'Not enough in the wallet';

// Every move of an agency's wallet (bucketBalance).
// `amount` comes in. `repayDebt` (default): what the agency owes from clawbacks
// (clawbackDue) is repaid from it first, only the rest is added. Only for money
// MySilah confirmed (admin-approved top-up, clawback refund); money the agency
// only says it sent (a bill payment's overage) is a plain credit: repayDebt false.
// `debit` goes out in the same write, only while the wallet holds it (never below 0).
// The debt and the wallet move in ONE conditional $inc on the agency's document
// ({ clawbackDue ≥ repaid, bucketBalance ≥ debit }): both change or neither, so
// nothing is ever put back by hand (a failed or unclear write can't leave one
// changed and the other undone twice). The debt changed between the read and the
// write: reads once more and retries; still racing: credits without repaying
// (the debt waits for the next credit).
// Returns { repaid, added, bucketBalance }, or null when nothing was written:
// the agency is missing, or its wallet does not hold `debit`.
// allowMinus: the debit may take the wallet below 0 (admin paying from a
// bucket that does not hold enough: the agency owes the minus).
const creditWallet = async (agencyId, amount, { debit = 0, repayDebt = true, allowMinus = false } = {}) => {
  const credit = money(amount);
  const taken = money(debit);
  if (!credit && !taken) {
    const user = await User.findById(agencyId).select('bucketBalance').lean();
    return user ? { repaid: 0, added: 0, bucketBalance: user.bucketBalance } : null;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const due = repayDebt && credit > 0 && attempt < 2
      ? (await User.findById(agencyId).select('clawbackDue').lean())?.clawbackDue
      : 0;
    const { deducted: repaid, sent: added } = splitPayout(credit, due);
    const filter = { _id: agencyId };
    const inc = { bucketBalance: added - taken };
    if (repaid > 0) {
      filter.clawbackDue = { $gte: repaid };
      inc.clawbackDue = -repaid;
    }
    if (taken > 0 && !allowMinus) filter.bucketBalance = { $gte: taken };
    const wallet = await User.findOneAndUpdate(filter, { $inc: inc }, { returnDocument: 'after' });
    if (wallet) return { repaid, added, bucketBalance: wallet.bucketBalance };
    // Missed with no debt condition: the agency is missing or its wallet is short.
    if (!repaid) return null;
    const now = await User.findById(agencyId).select('bucketBalance').lean();
    if (!now || (taken > 0 && !allowMinus && (Number(now.bucketBalance) || 0) < taken)) return null;
  }
  return null;
};

// What the agency owes on a clawback, taken from its wallet right away:
// min(balance, amount), never below 0 (conditional $inc). Another write changed
// the balance between the read and this one: reads once more and retries; still
// racing: takes nothing (the debt waits for the next wallet credit). Returns what was taken.
const takeFromWallet = async (agencyId, amount) => {
  if (!agencyId || !money(amount)) return 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const user = await User.findById(agencyId).select('bucketBalance').lean();
    const take = walletCover(user?.bucketBalance, amount);
    if (!take) return 0;
    const r = await User.updateOne(
      { _id: agencyId, bucketBalance: { $gte: take } },
      { $inc: { bucketBalance: -take } },
    );
    if (r.matchedCount > 0) return take;
  }
  return 0;
};

// Wallet history note for the part of a credit that repaid a clawback debt.
const clawbackDebtNote = (repaid) => `AED ${Number(repaid).toLocaleString()} used for clawback debt`;

// Which of `leadIds` are on a paid invoice (single `lead` or `leads` array) raised
// against `agencyId` (the leads' agency: another agency's invoice never counts), as strings.
const paidInvoiceLeadIds = async (leadIds, agencyId) => {
  const ids = (leadIds || []).filter(Boolean);
  if (!ids.length || !agencyId) return new Set();
  const invoices = await Invoice.find({ status: 'paid', agency: agencyId, $or: [{ lead: { $in: ids } }, { leads: { $in: ids } }] })
    .select('lead leads')
    .lean();
  const wanted = new Set(ids.map(String));
  const paid = new Set();
  for (const inv of invoices || []) {
    for (const id of [inv.lead, ...(inv.leads || [])]) {
      if (id && wanted.has(String(id))) paid.add(String(id));
    }
  }
  return paid;
};

// The save did not match: the lead was clawed back (or paid) after we read it.
const isSaveMiss = (err) =>
  err instanceof mongoose.Error.DocumentNotFoundError || err instanceof mongoose.Error.VersionError;

// Pays `net` to `to` on `lead`: the person's clawback debt is repaid first,
// `write({ deducted, sent })` records the payout on the lead, and the lead is
// saved only while it is not clawed back and still in the `expect` state (a
// clawback can claim it between our read and this write). When the save does
// not land, the debt taken is put back. Returns the split, or null on a miss.
const payOnLead = async (lead, { to, net, expect, write }) => {
  const split = await takeFromDue(to, net);
  try {
    write(split);
    lead.$where = { clawedBackAt: null, ...expect };
    await lead.save();
    return split;
  } catch (err) {
    await putBackDue(to, split.deducted);
    if (isSaveMiss(err)) return null;
    throw err;
  }
};

module.exports = {
  CLAWED_BACK_MESSAGE,
  AWAITING_CONFIRMATION_MESSAGE,
  PERIOD_ENDED_MESSAGE,
  NOT_ENOUGH_IN_WALLET,
  isSaveMiss,
  isClawedBack,
  clawbackPeriodDays,
  latestApprovalAt,
  clawbackWindow,
  planClawback,
  splitPayout,
  walletCover,
  takeFromDue,
  payOnLead,
  creditWallet,
  takeFromWallet,
  clawbackDebtNote,
  paidInvoiceLeadIds,
};
