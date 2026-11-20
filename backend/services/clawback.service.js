// Pure clawback rules (no I/O): the period, the window and who loses or owes what.
// See docs/superpowers/specs/2026-11-20-clawback-design.md in the app repo.
const { dubaiDayKey } = require('../utils/coins');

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

  const recipientId = idOf(lead.agencyOverrideAgency);
  const overrideAmount = money(lead.agencyOverrideAmount);
  const override = { userId: recipientId, lost: 0, debt: 0 };
  let overridePaidToClawingAgency = 0;
  if (recipientId) {
    if (lead.agencyOverrideStatus === 'pending') {
      override.lost = overrideAmount;
    } else if (lead.agencyOverrideStatus === 'paid') {
      if (recipientId === String(clawingAgencyId)) overridePaidToClawingAgency = overrideAmount;
      else override.debt = overrideAmount;
    }
  }

  const unpaid = !lead.agencyPaymentStatus || lead.agencyPaymentStatus === 'pending';
  const agency = unpaid
    ? { paymentStatus: 'cancelled', refund: 0 }
    : { paymentStatus: 'refunded', refund: Math.max(0, gross - overridePaidToClawingAgency) };

  return { agent, override, agency };
};

// A payout first covers what the person owes; the rest is sent.
const splitPayout = (net, due) => {
  const deducted = Math.min(money(net), money(due));
  return { deducted, sent: money(net) - deducted };
};

module.exports = {
  CLAWED_BACK_MESSAGE,
  isClawedBack,
  clawbackPeriodDays,
  latestApprovalAt,
  clawbackWindow,
  planClawback,
  splitPayout,
};
