// Profit report: what MySilah keeps of the money of a lead.
//
//   profit = bank commission
//            - what its agent was paid, less what was taken back of it
//            - the partner's share (super agent, small agency, referral agency)
//              to be paid or paid, less what was taken back of it
//
// The slab bonus of a small agency belongs to a month, not to a lead: it is its
// own line under the totals.

const num = (n) => Number(n) || 0;
const round = (n) => Math.round(num(n) * 100) / 100;

const hasShare = (lead) => num(lead.agencyOverrideAmount) > 0;
// Nothing was due to the agent: the lead is paid when the partner's share is.
const shareOnly = (lead) => !(num(lead.commission) > 0) && hasShare(lead);

/** A lead that was paid: its agent, or with commission 0 its partner. Rejected and clawed-back leads are not. */
export const isPaidLead = (lead) =>
  !lead.clawedBackAt && (shareOnly(lead) ? lead.agencyOverrideStatus === 'paid' : lead.commissionStatus === 'paid');

/** The day the lead was paid, for the date range and the months. */
export const paidDateOf = (lead) => (shareOnly(lead) ? lead.agencyOverridePaidAt : lead.commissionPaidAt) || null;

/** The money of one paid lead. A hold that is not released is still due to the agent, so it counts as paid. */
export const leadProfit = (lead) => {
  const received = num(lead.grossCommission);
  const paid = lead.commissionStatus === 'paid' ? num(lead.commission) - num(lead.commissionTakenBack) : 0;
  const share = lead.agencyOverrideStatus === 'paid' ? num(lead.agencyOverrideAmount) - num(lead.agencyOverrideTakenBack)
    : lead.agencyOverrideStatus === 'pending' ? num(lead.agencyOverrideAmount)
    : 0;
  return { received: round(received), paid: round(paid), share: round(share), profit: round(received - paid - share) };
};

/** Totals of leadProfit rows. */
export const profitTotals = (rows) => ['received', 'paid', 'share', 'profit'].reduce(
  (totals, key) => ({ ...totals, [key]: round((rows || []).reduce((s, r) => s + num(r[key]), 0)) }), {},
);

/** The profit of a period once its slab bonuses are taken off. */
export const lessBonuses = (profit, bonuses) => round(num(profit) - num(bonuses));

/** Profit per name (agency, agent, bank or month), highest first. Rows without a name are left out. */
export const profitBy = (rows, nameOf) => {
  const map = new Map();
  (rows || []).forEach((r) => {
    const name = nameOf(r);
    if (name) map.set(name, round((map.get(name) || 0) + r.profit));
  });
  return [...map].map(([name, profit]) => ({ name, profit })).sort((a, b) => b.profit - a.profit);
};

/**
 * The slab bonuses paid in a period: rows of GET /small-agencies/slab-bonuses,
 * `inPeriod(date)` decides on the day of the payment. What was taken back later
 * is no cost any more.
 */
export const paidSlabBonuses = (rows, inPeriod = () => true) => {
  const items = (rows || [])
    .filter((r) => r.paid?.paidAt && inPeriod(r.paid.paidAt))
    .map((r) => ({ date: r.paid.paidAt, amount: round(num(r.total) - num(r.takenBack)) }));
  return { items, count: items.length, total: round(items.reduce((s, i) => s + i.amount, 0)) };
};
