const num = (n) => Number(n) || 0;
// Loans give fractions, and adding them up leaves crumbs (0.1 + 0.2).
const round = (n) => Math.round(num(n) * 100) / 100;

// Mirrors the backend: per agent, a payout repays min(sum of net, clawbackDue).
// rows: { agentId, net, due }[] -> { deducted, sent }
export function clawbackDeductions(rows) {
  const byAgent = new Map();
  for (const r of rows || []) {
    const key = String(r.agentId);
    const cur = byAgent.get(key) || { net: 0, due: 0 };
    cur.net += Number(r.net) || 0;
    cur.due = Math.max(cur.due, Number(r.due) || 0);
    byAgent.set(key, cur);
  }
  let total = 0;
  let deducted = 0;
  for (const { net, due } of byAgent.values()) {
    total += net;
    deducted += Math.min(net, Math.max(0, due));
  }
  return { deducted: round(deducted), sent: round(total - deducted) };
}

// Payouts "SA Differ Status" tag: a clawed-back override is red, not "Pending".
export function overrideStatusTag(status) {
  if (status === 'paid') return { color: 'green', label: 'Paid' };
  if (status === 'clawed_back') return { color: 'red', label: 'Clawed back' };
  return { color: 'gold', label: 'Pending' };
}

/** A lead sent in but not approved yet can carry a share amount already ('none'): nothing is due then. */
export const isShareDue = (lead) => num(lead?.agencyOverrideAmount) > 0 && ['pending', 'paid', 'clawed_back'].includes(lead.agencyOverrideStatus);

/** AED of a paid share that was taken back since (a loan amount corrected down). A clawed-back share has its own red tag. */
export const shareTakenBack = (lead) => (lead?.agencyOverrideStatus === 'paid' ? num(lead.agencyOverrideTakenBack) : 0);

/**
 * Disbursed and not paid by its agency yet, so it can be settled from the
 * agency's wallet (same rule as POST /leads/pay-from-bucket-full). An agent
 * amount of 0 is fine when a partner has a share on the lead.
 */
export const canSettleFromWallet = (lead) =>
  lead.status === 'disbursed'
  && lead.agencyPaymentStatus === 'pending'
  && ['pending', 'none'].includes(lead.commissionStatus)
  && (num(lead.commission) > 0 || num(lead.agencyOverrideAmount) > 0)
  && !lead.clawedBackAt;

// Hold on one lead: cards only, rounded per lead like the server does.
const holdOf = (lead, holdPct) =>
  (lead.productType === 'credit_card' && holdPct > 0 ? Math.round((num(lead.commission) * holdPct) / 100) : 0);

// A small agency can get more than the bank pays. The wallet of the processing
// agency then pays only what the bank pays; MySilah covers the rest.
const walletPart = (lead, net) => (lead.smallAgency ? Math.min(net, Math.max(0, num(lead.grossCommission))) : net);

/**
 * The numbers of the pay window. mode: 'cash', 'bucket' (the agents are paid from
 * the agency's wallet) or 'bucket-full' (the wallet pays the full bank commission).
 * -> total: commissions, hold, net: total less hold, gross: bank commission,
 *    fromWallet: what the wallet pays, byMySilah: the part of net it does not pay,
 *    deducted: clawback debt repaid, sent: what the agents get now,
 *    unpaid: leads whose agent gets nothing.
 */
export function payoutSums(leads, { mode = 'cash', holdPct = 0 } = {}) {
  const sum = (f) => round((leads || []).reduce((s, l) => s + f(l), 0));
  const netOf = (l) => num(l.commission) - holdOf(l, holdPct);
  const net = sum(netOf);
  const gross = sum((l) => num(l.grossCommission));
  const fromWallet = mode === 'bucket-full' ? gross : mode === 'bucket' ? sum((l) => walletPart(l, netOf(l))) : 0;
  return {
    total: sum((l) => num(l.commission)),
    hold: sum((l) => holdOf(l, holdPct)),
    net,
    gross,
    fromWallet,
    byMySilah: mode === 'bucket' ? round(net - fromWallet) : 0,
    ...clawbackDeductions((leads || []).map((l) => ({ agentId: l.agent?._id, net: netOf(l), due: l.agent?.clawbackDue }))),
    unpaid: (leads || []).filter((l) => !(num(l.commission) > 0)).length,
  };
}
