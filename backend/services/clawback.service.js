// Clawback rules: the period, the window and who loses or owes what (pure), and
// how a payout repays a person's clawback debt (takeFromDue / payOnLead, I/O).
// See docs/superpowers/specs/2026-11-20-clawback-design.md in the app repo.
const mongoose = require('mongoose');
const { dubaiDayKey } = require('../utils/coins');
const User = require('../models/User');

const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000;
const CLAWED_BACK_MESSAGE = 'This lead was clawed back';

const money = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Number(n)) : 0);
const idOf = (x) => (x ? String(x._id || x) : null);

const isClawedBack = (lead) => !!lead?.clawedBackAt;

// Same formula markCommissionPaid uses.
const clawbackPeriodDays = (card) => card?.clawbackDays || card?.clawbackMonths * 30 || 90;

const latestApprovalAt = (lead) => {
  let latest = null;
  for (const h of lead?.statusHistory || []) {
    if (h.status !== 'approved' || !h.changedAt) continue;
    const at = new Date(h.changedAt);
    if (!latest || at > latest) latest = at;
  }
  return latest;
};

const refuse = (reason) => ({ allowed: false, until: null, reason });

const clawbackWindow = (lead, card, now) => {
  if (lead.productType !== 'credit_card') return refuse('Only credit card leads can be clawed back');
  if (!['approved', 'disbursed'].includes(lead.status)) return refuse('Only approved leads can be clawed back');
  if (isClawedBack(lead)) return refuse('This lead was already clawed back');
  const approvedAt = latestApprovalAt(lead);
  if (!approvedAt) return refuse('This lead has no approval date');
  // Last allowed Dubai day = approval Dubai day + period; it ends at 23:59:59.999 Dubai.
  const [y, m, d] = dubaiDayKey(approvedAt).split('-').map(Number);
  const until = new Date(Date.UTC(y, m - 1, d + clawbackPeriodDays(card) + 1) - DUBAI_OFFSET_MS - 1);
  if (now > until) return { allowed: false, until, reason: 'The clawback period for this lead has ended' };
  return { allowed: true, until, reason: null };
};

const planClawback = (lead, { clawingAgencyId }) => {
  const commission = money(lead.commission);
  const gross = money(lead.grossCommission);
  const agentId = idOf(lead.agent);

  const agent = { userId: agentId, lost: 0, holdCancelled: 0, debt: 0 };
  if (agentId) {
    if (lead.commissionStatus === 'paid') {
      agent.holdCancelled = lead.holdReleased ? 0 : Math.min(money(lead.holdAmount), commission);
      agent.debt = commission - agent.holdCancelled;
    } else if (lead.commissionStatus !== 'clawed_back') {
      agent.lost = commission;
    }
  }

  const unpaid = !lead.agencyPaymentStatus || lead.agencyPaymentStatus === 'pending';

  const recipientId = idOf(lead.agencyOverrideAgency);
  const overrideAmount = money(lead.agencyOverrideAmount);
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

  const agency = unpaid
    ? { paymentStatus: 'cancelled', refund: 0 }
    : { paymentStatus: 'refunded', refund: gross - netted };

  return { agent, override, agency };
};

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
  isClawedBack,
  clawbackPeriodDays,
  latestApprovalAt,
  clawbackWindow,
  planClawback,
  splitPayout,
  takeFromDue,
  payOnLead,
};
